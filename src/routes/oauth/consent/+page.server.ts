import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { redirectToLogin } from '$lib/server/redirect';
import { loadConsentRequest } from '$lib/server/services/connections';
import type { PageServerLoad } from './$types';

// MCP クライアントへの許可の確認。認可エンドポイントが署名つきのクエリ(client_id・redirect_uri・scope など)で送ってくる。
// 許可 / 拒否の送信は画面から Better Auth の /oauth2/consent へ(署名の検証はそちらでも行う)。
// 表示も署名を確かめてから出す。client_id / redirect_uri が 2 つ以上あると、表示に使う値と
// 署名で守られた値が食い違いうるので、そのときも許可ボタンを出さない。
export const load: PageServerLoad = async ({ locals, url, platform }) => {
	if (!locals.user) redirectToLogin(url.pathname + url.search);

	const q = url.searchParams;
	const secret = platform?.env.BETTER_AUTH_SECRET;
	if (
		!secret ||
		q.getAll('client_id').length !== 1 ||
		q.getAll('redirect_uri').length !== 1 ||
		!(await verifyOAuthQueryParams(url.search, secret))
	) {
		return { request: null, scopes: [] as string[], requestedScopes: [] as string[] };
	}
	const request = await loadConsentRequest(
		locals.db,
		q.get('client_id') ?? '',
		q.get('redirect_uri') ?? ''
	);
	if (!request) return { request: null, scopes: [] as string[], requestedScopes: [] as string[] };

	// 権限の説明は events:read と answers:write の行だけ(offline_access は接続を続けるためのもので、触れる範囲は増えない)。
	// requestedScopes は要求そのもの。answers:write を外して許可するときに、残りをそのまま送り返す
	const requestedScopes = (q.get('scope') ?? '').split(' ').filter(Boolean);
	const scopes = requestedScopes.filter((s) => s === 'events:read' || s === 'answers:write');
	return { request, scopes, requestedScopes };
};
