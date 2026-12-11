import { and, count, eq, gt } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { Database } from './db';
import { oauthRegisterLog } from './db/schema';

// OAuth の動的クライアント登録(POST /api/auth/oauth2/register)の守り。
// 登録口は未ログインで叩けるので、hooks.server.ts がここで検査してから Better Auth に渡す。
// 上限を変えるときはこの定数だけを変える。

/** 同じ IP からの登録の上限(この件数に達したら拒否) */
export const REGISTER_LIMIT_PER_IP = 10;
export const REGISTER_IP_WINDOW_MS = 60 * 60 * 1000; // 1 時間
/** 全体の登録の上限(D1 の書込枠を守る本体) */
export const REGISTER_LIMIT_GLOBAL = 200;
export const REGISTER_GLOBAL_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 時間
/** 本文の大きさ(バイト) */
export const MAX_REGISTRATION_BODY_BYTES = 4096;
/** client_name の長さ(文字) */
export const MAX_CLIENT_NAME_LENGTH = 60;
/** redirect_uris の件数 */
export const MAX_REDIRECT_URIS = 5;
/** redirect_uris の 1 件の長さ(文字) */
export const MAX_REDIRECT_URI_LENGTH = 255;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const ALLOWED_GRANT_TYPES = new Set(['authorization_code', 'refresh_token']);
const ALLOWED_AUTH_METHODS = new Set(['none', 'client_secret_basic', 'client_secret_post']);
const ALLOWED_APPLICATION_TYPES = new Set(['web', 'native']);

// 制御文字・書式文字(ゼロ幅・双方向制御を含む)・行/段落区切り
const INVISIBLE_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export type RegistrationError = 'invalid_client_metadata' | 'invalid_redirect_uri';

export type SanitizeResult =
	| { ok: true; body: Record<string, unknown> }
	| { ok: false; error: RegistrationError; description: string };

function fail(error: RegistrationError, description: string): SanitizeResult {
	return { ok: false, error, description };
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// https はループバック以外のホスト、http はループバックだけ。独自スキームは受けない
function redirectUriProblem(uri: unknown): string | null {
	if (typeof uri !== 'string') return 'redirect_uris must be strings';
	if (uri.length > MAX_REDIRECT_URI_LENGTH) return 'redirect_uri is too long';
	if (uri.includes('#')) return 'redirect_uri must not contain a fragment';
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return 'redirect_uri is not a valid URL';
	}
	if (url.username || url.password) return 'redirect_uri must not contain credentials';
	const loopback = LOOPBACK_HOSTS.has(url.hostname);
	if (url.protocol === 'https:' && !loopback) return null;
	if (url.protocol === 'http:' && loopback) return null;
	return 'redirect_uri must be https (non-loopback) or http on a loopback host';
}

/**
 * 登録の本文を、許可した項目だけで作り直す(RFC 7591 はサーバによる値の無視・置換を認めている)。
 * DB も Request も触らない純粋な関数。
 */
export function sanitizeRegistration(raw: unknown): SanitizeResult {
	if (!isRecord(raw)) return fail('invalid_client_metadata', 'body must be a JSON object');
	const body: Record<string, unknown> = {};

	const uris = raw.redirect_uris;
	if (!Array.isArray(uris) || uris.length === 0) {
		return fail('invalid_redirect_uri', 'redirect_uris is required');
	}
	if (uris.length > MAX_REDIRECT_URIS) {
		return fail('invalid_redirect_uri', `at most ${MAX_REDIRECT_URIS} redirect_uris`);
	}
	for (const uri of uris) {
		const problem = redirectUriProblem(uri);
		if (problem) return fail('invalid_redirect_uri', problem);
	}
	body.redirect_uris = [...uris];

	if (raw.client_name !== undefined) {
		if (typeof raw.client_name !== 'string') {
			return fail('invalid_client_metadata', 'client_name must be a string');
		}
		const name = raw.client_name.replace(INVISIBLE_CHARS, '').trim();
		if ([...name].length > MAX_CLIENT_NAME_LENGTH) {
			return fail('invalid_client_metadata', `client_name must be at most ${MAX_CLIENT_NAME_LENGTH} characters`);
		}
		// 空になったら項目ごと落とす(画面では「名前のないアプリ」)
		if (name) body.client_name = name;
	}

	if (raw.grant_types !== undefined) {
		if (!Array.isArray(raw.grant_types)) {
			return fail('invalid_client_metadata', 'grant_types must be an array');
		}
		const grants = [...new Set(raw.grant_types)].filter(
			(g): g is string => typeof g === 'string' && ALLOWED_GRANT_TYPES.has(g)
		);
		if (!grants.includes('authorization_code')) {
			return fail('invalid_client_metadata', 'grant_types must include authorization_code');
		}
		body.grant_types = grants;
	}

	const rt = raw.response_types;
	if (Array.isArray(rt) && rt.length === 1 && rt[0] === 'code') {
		body.response_types = ['code'];
	}

	if (raw.token_endpoint_auth_method !== undefined) {
		const method = raw.token_endpoint_auth_method;
		if (typeof method !== 'string' || !ALLOWED_AUTH_METHODS.has(method)) {
			return fail('invalid_client_metadata', 'unsupported token_endpoint_auth_method');
		}
		body.token_endpoint_auth_method = method;
	}

	const appType = raw.application_type;
	if (typeof appType === 'string' && ALLOWED_APPLICATION_TYPES.has(appType)) {
		body.application_type = appType;
	}

	return { ok: true, body };
}

// IPv6 を 8 つの 16 ビット区切りに展開する。形が崩れていれば null
function expandIpv6(ip: string): string[] | null {
	const halves = ip.split('::');
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(':') : [];
	const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
	const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
	const parts = [...head, ...Array(fill).fill('0'), ...tail];
	if (parts.length !== 8 || !parts.every((p) => /^[0-9a-f]{1,4}$/i.test(p))) return null;
	return parts.map((p) => p.toLowerCase().padStart(4, '0'));
}

/** IP が無い・読めないときにまとめて数えるバケット */
export const UNKNOWN_IP_BUCKET = 'unknown';

/**
 * 数える単位の IP。IPv6 は先頭 64 ビットに丸める(1 人が /64 をまるごと持つことが多いため)。
 * 無い・形が崩れている値は UNKNOWN_IP_BUCKET にまとめる(例外にしない)
 */
export function normalizeIp(ip: string | null | undefined): string {
	const v = typeof ip === 'string' ? ip.trim() : '';
	if (!v) return UNKNOWN_IP_BUCKET;
	if (!v.includes(':')) return /^\d{1,3}(\.\d{1,3}){3}$/.test(v) ? v : UNKNOWN_IP_BUCKET;
	// IPv4 射影アドレス(::ffff:1.2.3.4)は IPv4 として数える
	const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
	if (mapped) return mapped[1];
	const parts = expandIpv6(v.replace(/^\[|\]$/g, '').split('%')[0]);
	return parts ? `${parts.slice(0, 4).join(':')}::/64` : UNKNOWN_IP_BUCKET;
}

/** HMAC-SHA256(鍵 BETTER_AUTH_SECRET、値は IP)の 16 進 32 文字。IP の平文は保存しない */
export async function hashIp(secret: string, ip: string | null | undefined): Promise<string> {
	const enc = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		enc.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const sig = await crypto.subtle.sign('HMAC', key, enc.encode(normalizeIp(ip)));
	return [...new Uint8Array(sig)]
		.map((b) => b.toString(16).padStart(2, '0'))
		.join('')
		.slice(0, 32);
}

/**
 * 登録を受けてよいかを数える。読むだけで、何も書かない。
 * recorded が true なら、自分の記録を書いたあとの数え直し(自分の 1 行も数に入るので、上限 + 1 から拒否)。
 * 書く前に一度、書いたあとにもう一度数えるので、同時に来た要求どうしでも上限を超えて通らない
 */
export async function registrationLimit(
	db: Database,
	ipHash: string,
	now: number,
	recorded = false
): Promise<'ok' | 'ip' | 'global'> {
	const own = recorded ? 1 : 0;
	const [byIp] = await db
		.select({ n: count() })
		.from(oauthRegisterLog)
		.where(
			and(
				eq(oauthRegisterLog.ipHash, ipHash),
				gt(oauthRegisterLog.createdAt, new Date(now - REGISTER_IP_WINDOW_MS))
			)
		);
	if (byIp.n >= REGISTER_LIMIT_PER_IP + own) return 'ip';
	const [all] = await db
		.select({ n: count() })
		.from(oauthRegisterLog)
		.where(gt(oauthRegisterLog.createdAt, new Date(now - REGISTER_GLOBAL_WINDOW_MS)));
	if (all.n >= REGISTER_LIMIT_GLOBAL + own) return 'global';
	return 'ok';
}

/** Better Auth に渡す前に 1 行書き、その id を返す(登録に失敗しても消さない。失敗も 1 回に数える) */
export async function recordRegistration(db: Database, ipHash: string, now: number): Promise<string> {
	const id = nanoid();
	await db.insert(oauthRegisterLog).values({ id, ipHash, createdAt: new Date(now) });
	return id;
}

/** 書いたあとの数え直しで上限を超えていた要求の記録を消す */
export async function deleteRegistration(db: Database, id: string): Promise<void> {
	await db.delete(oauthRegisterLog).where(eq(oauthRegisterLog.id, id));
}
