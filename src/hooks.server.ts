import { json, text, type Handle, type RequestEvent } from '@sveltejs/kit';
import { building } from '$app/environment';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { createDb, type Database } from '$lib/server/db';
import { createAuth, type Auth } from '$lib/server/auth';
import {
	MAX_REGISTRATION_BODY_BYTES,
	deleteRegistration,
	hashIp,
	recordRegistration,
	registrationLimit,
	sanitizeRegistration,
	type RegistrationError
} from '$lib/server/oauth-register-guard';
import { cleanupOAuthClients } from '$lib/server/services/oauth-clients';

// SvelteKit の CSRF 検査(csrf.trustedOrigins: ['*'] で無効化済み)をここで行う。
// 判定は SvelteKit と同じ: form 系の Content-Type で、Origin が無いか自サイトと違えば 403。
// 除外は OAuth のトークン交換と revoke だけ(MCP クライアントは Origin なしの form POST で来る。
// Cookie を使わず、コードと PKCE / リフレッシュトークンで守られる)。
// SvelteKit と違い dev でも検査する(e2e で確かめるため)。
const CSRF_EXEMPT_PATHS = new Set(['/api/auth/oauth2/token', '/api/auth/oauth2/revoke']);
const FORM_CONTENT_TYPES = new Set([
	'application/x-www-form-urlencoded',
	'multipart/form-data',
	'text/plain',
	'application/x-sveltekit-formdata'
]);

function isCrossSiteForm(event: RequestEvent): boolean {
	const { request, url } = event;
	if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return false;
	const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
	if (!FORM_CONTENT_TYPES.has(type)) return false;
	if (CSRF_EXEMPT_PATHS.has(url.pathname)) return false;
	return request.headers.get('origin') !== url.origin;
}

function registrationError(status: number, error: RegistrationError, description: string) {
	return json({ error, error_description: description }, { status });
}

// 本文を上限 + 1 バイトまで読む。超えたらそこで読むのをやめて null
async function readBodyCapped(request: Request, max: number): Promise<string | null> {
	if (!request.body) return '';
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > max) {
			// cancel() だと vite dev(Node)が応答を返す前に接続を切る(e2e の chunked で再現)。
			// 読み残しは捨てられるので、ロックを外すだけにする
			reader.releaseLock();
			return null;
		}
		chunks.push(value);
	}
	const buf = new Uint8Array(size);
	let offset = 0;
	for (const c of chunks) {
		buf.set(c, offset);
		offset += c.byteLength;
	}
	return new TextDecoder().decode(buf);
}

// POST /api/auth/oauth2/register(未認証の動的クライアント登録)。
// 大きさ → 本文の作り直し → 上限確認(読むだけ) → 記録を 1 行書いて数え直し
// → Cookie / Authorization を外して Better Auth へ → 201 なら掃除。
// 書く前の確認で拒否するときは D1 に書かない。書いたあとの数え直しは同時に来た要求で上限を超えないため。
// Better Auth が 201 以外を返しても記録は消さない(失敗も 1 回に数え、拒否を書込なしに保つ)。
async function handleRegistration(event: RequestEvent, db: Database, auth: Auth, secret: string) {
	const declared = Number(event.request.headers.get('content-length') ?? '0');
	if (declared > MAX_REGISTRATION_BODY_BYTES) {
		return registrationError(400, 'invalid_client_metadata', 'request body is too large');
	}
	const raw = await readBodyCapped(event.request, MAX_REGISTRATION_BODY_BYTES);
	if (raw === null) {
		return registrationError(400, 'invalid_client_metadata', 'request body is too large');
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return registrationError(400, 'invalid_client_metadata', 'request body must be JSON');
	}
	const result = sanitizeRegistration(parsed);
	if (!result.ok) return registrationError(400, result.error, result.description);

	// cf-connecting-ip が無いと getClientAddress は null を返す(環境によっては例外)。
	// そのときは normalizeIp が固定のバケットにまとめる
	let address: string | null = null;
	try {
		address = event.getClientAddress();
	} catch {
		address = null;
	}
	const now = Date.now();
	const ipHash = await hashIp(secret, address);
	const tooMany = () =>
		json(
			{ error: 'temporarily_unavailable', error_description: 'too many registrations' },
			{ status: 429, headers: { 'Retry-After': '3600' } }
		);
	if ((await registrationLimit(db, ipHash, now)) !== 'ok') return tooMany();
	const logId = await recordRegistration(db, ipHash, now);
	if ((await registrationLimit(db, ipHash, now, true)) !== 'ok') {
		await deleteRegistration(db, logId);
		return tooMany();
	}

	// ログイン中の人が叩いても「持ち主なし」の登録にする(掃除の条件を 1 つにするため)
	const headers = new Headers(event.request.headers);
	headers.delete('cookie');
	headers.delete('authorization');
	headers.delete('content-length');
	headers.set('content-type', 'application/json');
	const response = await auth.handler(
		new Request(event.request.url, { method: 'POST', headers, body: JSON.stringify(result.body) })
	);
	if (response.status !== 201) return response;
	try {
		await cleanupOAuthClients(db, now);
	} catch (e) {
		console.error('[oauth-register] cleanup failed:', e instanceof Error ? e.message : e);
	}
	return response;
}

// クリックジャッキング対策: どの応答も他サイトの iframe に入れさせない(同意画面の「許可する」を重ねて押させない)。
// 既に CSP があれば frame-ancestors だけ足す。Response.redirect() などヘッダを変えられない応答は作り直す
function denyFraming(response: Response): Response {
	let res = response;
	try {
		res.headers.set('X-Frame-Options', 'DENY');
	} catch {
		res = new Response(response.body, response);
		res.headers.set('X-Frame-Options', 'DENY');
	}
	const csp = res.headers.get('content-security-policy');
	if (!csp) {
		res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
	} else if (!/(^|;)\s*frame-ancestors\b/i.test(csp)) {
		res.headers.set('Content-Security-Policy', `${csp}; frame-ancestors 'none'`);
	}
	return res;
}

export const handle: Handle = async (input) => denyFraming(await handleRequest(input));

// D1 バインディングはリクエストごとに platform.env から取る必要があるため、
// DB / Better Auth はここでリクエストごとに生成して locals に注入する(シングルトン禁止)。
const handleRequest: Handle = async ({ event, resolve }) => {
	if (isCrossSiteForm(event)) {
		const message = `Cross-site ${event.request.method} form submissions are forbidden`;
		return event.request.headers.get('accept') === 'application/json'
			? json({ message }, { status: 403 })
			: text(message, { status: 403 });
	}

	if (building || !event.platform) {
		return resolve(event);
	}

	const db = createDb(event.platform.env.DB);
	const auth = createAuth(db, event.platform.env);
	event.locals.db = db;
	event.locals.auth = auth;
	event.locals.user = null;
	event.locals.session = null;

	const path = event.url.pathname;

	// OAuth のメタデータ(RFC 9728 / RFC 8414)は Better Auth のプラグインが自分で答える。
	// svelteKitHandler は /api/auth/* しか渡さないので、ここで直接渡す
	if (path.startsWith('/.well-known/oauth-')) {
		return auth.handler(event.request);
	}

	if (event.request.method === 'POST' && path === '/api/auth/oauth2/register') {
		return handleRegistration(event, db, auth, event.platform.env.BETTER_AUTH_SECRET);
	}

	// /mcp は Bearer トークンだけで認証する。Cookie のセッションは見ない
	if (path === '/mcp' || path.startsWith('/mcp/')) {
		return resolve(event);
	}

	const session = await auth.api.getSession({ headers: event.request.headers });
	event.locals.user = session?.user ?? null;
	event.locals.session = session?.session ?? null;

	// /api/auth/* は svelteKitHandler が Better Auth に委譲する
	return svelteKitHandler({ event, resolve, auth, building });
};
