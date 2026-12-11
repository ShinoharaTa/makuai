import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { requireMcpAuth } from '@better-auth/mcp';
import {
	WebStandardStreamableHTTPServerTransport,
	createMcpHandler,
	isLegacyRequest
} from '@modelcontextprotocol/server';
import { mcpResource } from '$lib/server/auth';
import { oauthConsent } from '$lib/server/db/schema';
import { MCP_REQUIRED_SCOPES, createMcpServer } from '$lib/server/mcp/server';
import type { RequestHandler } from './$types';

// MCP(リモート、Streamable HTTP)の入口。Bearer トークンだけで認証する(Cookie は hooks で見ていない)。
// ステートレス: リクエストごとにサーバを作り、JSON で 1 回答える(SSE・セッションなし)。GET は 405。
// 2026-07-28 版の形と、initialize から始める旧来の形の両方を受ける(@modelcontextprotocol/server)。

const REQUIRED_SCOPES = MCP_REQUIRED_SCOPES;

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

			// actor はトークンの sub だけから作る
			const actor = { userId: String(claims.sub) };
			const factory = () => createMcpServer(locals.db, actor);
			// 本文・ヘッダ(Authorization)はログに出さない(JSON の構文エラーの文言は本文の一部を含むので出さない)
			const onerror = (e: Error) =>
				console.error('[mcp]', e.name, e instanceof SyntaxError ? '' : e.message);

			// initialize から始める旧来(2025 年版)の形。SDK の既定の受け口は SSE で返すので、
			// JSON で返すトランスポートを自分でつなぐ(ステートレス: セッション ID を出さない)
			if (await isLegacyRequest(req)) {
				const server = factory();
				const transport = new WebStandardStreamableHTTPServerTransport({
					sessionIdGenerator: undefined,
					enableJsonResponse: true
				});
				transport.onerror = onerror;
				await server.connect(transport);
				try {
					return await transport.handleRequest(req);
				} finally {
					void transport.close().catch(() => {});
					void server.close().catch(() => {});
				}
			}
			// subscriptions/listen(通知を待つ SSE)は受けない。SDK は通知が無くても SSE を開いたままにするため
			const message = (await req
				.clone()
				.json()
				.catch(() => null)) as { id?: unknown; method?: unknown } | null;
			if (message?.method === 'subscriptions/listen') {
				return jsonRpcError(message.id, -32601, 'Method not found');
			}
			// 2026-07-28 版の形(リクエストごとの _meta つき)。手前で毎回作るので、作るたびに出る
			// SDK の診断(responseMode: 'json' の注意)は捨てる。エラーは onerror で出る
			return createMcpHandler(factory, {
				legacy: 'reject',
				responseMode: 'json',
				onerror,
				logger: {}
			}).fetch(req);
		},
		{ resource, requiredScopes: REQUIRED_SCOPES }
	);
	return handler(request);
};
