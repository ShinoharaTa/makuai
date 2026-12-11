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
