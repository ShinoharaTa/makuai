import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { requireMcpAuth } from '@better-auth/mcp';
import { mcpResource } from '$lib/server/auth';
import { oauthConsent } from '$lib/server/db/schema';
import type { RequestHandler } from './$types';

// MCP(リモート、Streamable HTTP)の入口。Bearer トークンだけで認証する(Cookie は hooks で見ていない)。
// いまはスタブ: 認証が通れば「メソッドなし」を返す。ツールは次の PR で足す。

const REQUIRED_SCOPES = ['events:read'];

function jsonRpcError(id: unknown, code: number, message: string, status = 200, headers?: HeadersInit) {
	return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: id ?? null }), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});
}

export const POST: RequestHandler = async ({ request, url, locals, platform }) => {
	const origin = request.headers.get('origin');
	if (origin && origin !== url.origin) error(403, 'Forbidden');

	const resource = mcpResource(platform!.env);
	const handler = requireMcpAuth(
		locals.auth,
		async (req, claims) => {
			// JWT は失効させられないので、同意が消えていたら(連携の解除)期限内でも止める
			const consent = await locals.db
				.select({ id: oauthConsent.id })
				.from(oauthConsent)
				.where(
					and(eq(oauthConsent.userId, String(claims.sub)), eq(oauthConsent.clientId, String(claims.azp)))
				)
				.limit(1);
			if (consent.length === 0) {
				const metadata = `${url.origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`;
				return jsonRpcError(null, -32000, 'consent revoked', 401, {
					'WWW-Authenticate': `Bearer error="invalid_token", error_description="consent revoked", resource_metadata="${metadata}", scope="${REQUIRED_SCOPES.join(' ')}"`
				});
			}

			let body: { id?: unknown } | null = null;
			try {
				body = await req.json();
			} catch {
				return jsonRpcError(null, -32700, 'Parse error');
			}
			return jsonRpcError(body?.id, -32601, 'まだツールはありません');
		},
		{ resource, requiredScopes: REQUIRED_SCOPES }
	);
	return handler(request);
};
