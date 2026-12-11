import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { requireMcpAuth } from '@better-auth/mcp';
import { createInsufficientScopeError } from 'better-auth/oauth2';
import {
	WebStandardStreamableHTTPServerTransport,
	createMcpHandler,
	isLegacyRequest
} from '@modelcontextprotocol/server';
import { mcpResource } from '$lib/server/auth';
import { oauthConsent } from '$lib/server/db/schema';
import {
	MCP_CHALLENGE_SCOPES,
	MCP_REQUIRED_SCOPES,
	MCP_WRITE_SCOPE,
	MCP_WRITE_TOOLS,
	createMcpServer
} from '$lib/server/mcp/server';
import { toStringArray } from '$lib/server/services/connections';
import { isWriteRateLimited, recordAudit } from '$lib/server/services/mcp-audit';
import type { RequestHandler } from './$types';

// MCP(リモート、Streamable HTTP)の入口。Bearer トークンだけで認証する(Cookie は hooks で見ていない)。
// ステートレス: リクエストごとにサーバを作り、JSON で 1 回答える(SSE・セッションなし)。GET は 405。
// 2026-07-28 版の形と、initialize から始める旧来の形の両方を受ける(@modelcontextprotocol/server)。

const REQUIRED_SCOPES = MCP_REQUIRED_SCOPES;
const CHALLENGE_SCOPES = MCP_CHALLENGE_SCOPES;

type JsonRpcMessage = { id?: unknown; method?: unknown; params?: { name?: unknown } };

/** 本文のうち、書込ツールを呼んでいるもの(配列で来ても見る)。無ければ null */
function writeToolCall(body: unknown): string | null {
	for (const m of (Array.isArray(body) ? body : [body]) as (JsonRpcMessage | null)[]) {
		const name = m?.method === 'tools/call' ? m.params?.name : undefined;
		if (typeof name === 'string' && MCP_WRITE_TOOLS.includes(name)) return name;
	}
	return null;
}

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
				.select({ id: oauthConsent.id, scopes: oauthConsent.scopes })
				.from(oauthConsent)
				.where(
					and(eq(oauthConsent.userId, String(claims.sub)), eq(oauthConsent.clientId, String(claims.azp)))
				)
				.limit(1);
			if (consent.length === 0) {
				const metadata = `${url.origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`;
				return jsonRpcError(null, -32000, 'consent revoked', 401, {
					'WWW-Authenticate': `Bearer error="invalid_token", error_description="consent revoked", resource_metadata="${metadata}", scope="${CHALLENGE_SCOPES.join(' ')}"`
				});
			}

			// actor はトークンの sub だけから作る
			const actor = { userId: String(claims.sub) };
			const clientId = String(claims.azp);
			// 使える権限は、トークンの scope と今の同意の scopes の両方にあるものだけ。
			// 解除 → 同じクライアントで狭い権限でつなぎ直すと同意の行は残るが、期限内の旧トークンは広い scope を持つため
			const tokenScopes = new Set(typeof claims.scope === 'string' ? claims.scope.split(' ') : []);
			const consentScopes = new Set(toStringArray(consent[0].scopes));
			const allowed = (scope: string) => tokenScopes.has(scope) && consentScopes.has(scope);
			if (!REQUIRED_SCOPES.every(allowed)) throw createInsufficientScopeError(CHALLENGE_SCOPES);
			const canWrite = allowed(MCP_WRITE_SCOPE);

			const body = (await req
				.clone()
				.json()
				.catch(() => null)) as unknown;
			// answers:write の無いトークン(または同意)で書込ツールを呼んだら、SDK に渡す前に HTTP 403 + insufficient_scope。
			// ツールの結果として返すと、クライアントが再同意を始めない
			const deniedTool = canWrite ? null : writeToolCall(body);
			if (deniedTool) {
				// 記録は上限の内側だけ。記録に失敗しても 403 は返す
				const now = Date.now();
				try {
					if (!(await isWriteRateLimited(locals.db, actor.userId, now))) {
						await recordAudit(
							locals.db,
							{ userId: actor.userId, clientId, tool: deniedTool, eventId: null, outcome: 'denied_scope' },
							now
						);
					}
				} catch (e) {
					console.error('[mcp] audit', e instanceof Error ? e.name : typeof e);
				}
				throw createInsufficientScopeError(CHALLENGE_SCOPES);
			}

			const factory = () => createMcpServer(locals.db, actor, { clientId, canWrite });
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
			const message = body as JsonRpcMessage | null;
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
		{ resource, requiredScopes: REQUIRED_SCOPES, challengeScopes: CHALLENGE_SCOPES }
	);
	return handler(request);
};
