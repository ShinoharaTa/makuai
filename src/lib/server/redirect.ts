import { redirect } from '@sveltejs/kit';

// オープンリダイレクト防止: サイト内パスのみ許可(#68)
// `//evil` だけでなく `/\evil`(ブラウザが `//` と同じに扱う)、制御文字・空白を含むものも拒否する。
export function safeRedirectTo(raw: string | null): string {
	if (!raw || !raw.startsWith('/')) return '/';
	if (raw[1] === '/' || raw[1] === '\\') return '/';
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f\s\\]/.test(raw)) return '/';
	try {
		const base = 'https://makuai.invalid';
		const u = new URL(raw, base);
		if (u.origin !== base) return '/';
		const out = u.pathname + u.search + u.hash;
		// `/..//evil` などは正規化すると `//evil` になる。正規化後も同じ検査をする
		if (!out.startsWith('/') || out[1] === '/' || out[1] === '\\') return '/';
		return out;
	} catch {
		return '/';
	}
}

export function redirectToLogin(pathname: string): never {
	redirect(302, `/login?redirectTo=${encodeURIComponent(pathname)}`);
}

// 署名のためにだけ付く項目(認可要求そのものではない)
const OAUTH_SIGNING_PARAMS = ['sig', 'exp', 'ba_iat', 'ba_param', 'ba_pl'];

/**
 * 認可エンドポイントが未ログインの利用者を /login へ送るとき、元の認可要求に署名を付けてクエリで渡す。
 * そのクエリがあれば、ログイン後の戻り先を「認可の続き」(/api/auth/oauth2/authorize?<元の要求>)にする。
 * 署名は検証しない(戻り先はサイト内で、認可エンドポイントがクライアントと戻り先を検証し直す)。
 */
export function oauthContinuePath(url: URL): string | null {
	const params = new URLSearchParams(url.search);
	if (!params.has('sig') || !params.get('client_id') || !params.get('response_type')) return null;
	for (const name of OAUTH_SIGNING_PARAMS) params.delete(name);
	// prompt=login はログインし直しの要求。ここでログインしたので外す(外さないと /login に戻り続ける)
	const prompt = params.get('prompt');
	if (prompt) {
		const rest = prompt.split(' ').filter((p) => p && p !== 'login');
		if (rest.length > 0) params.set('prompt', rest.join(' '));
		else params.delete('prompt');
	}
	params.delete('redirectTo');
	return `/api/auth/oauth2/authorize?${params.toString()}`;
}
