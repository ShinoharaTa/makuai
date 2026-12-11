import { and, desc, eq, max } from 'drizzle-orm';
import type { Database } from '../db';
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } from '../db/schema';
import { err, ok, type Actor, type Result } from './errors';

// 連携中のアプリ(MCP クライアントへの OAuth の同意)の一覧と解除。
// 同意画面(/oauth/consent)の戻り先の表示と検証もここに置く(一覧と同じ見せ方にするため)。

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** 戻り先の見せ方。ループバックはホスト名ではなく「この端末で動いているアプリ」として出す */
export type RedirectView = { host: string; loopback: boolean };

export function redirectView(uri: string): RedirectView | null {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return null;
	}
	if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) {
		return { host: url.hostname, loopback: true };
	}
	if (url.protocol !== 'https:') return null;
	return { host: url.hostname, loopback: false };
}

/**
 * 要求の戻り先が、クライアントの登録済みの戻り先に含まれるか。
 * ループバック(http の localhost / 127.0.0.1 / [::1])はポートを無視する(RFC 8252 §7.3)。
 */
export function isRegisteredRedirect(registered: string[], requested: string): boolean {
	if (registered.includes(requested)) return true;
	let req: URL;
	try {
		req = new URL(requested);
	} catch {
		return false;
	}
	if (req.protocol !== 'http:' || !LOOPBACK_HOSTS.has(req.hostname)) return false;
	return registered.some((r) => {
		try {
			const u = new URL(r);
			return (
				u.protocol === req.protocol &&
				u.hostname === req.hostname &&
				u.pathname === req.pathname &&
				u.search === req.search
			);
		} catch {
			return false;
		}
	});
}

export function toStringArray(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
	if (typeof value === 'string') {
		try {
			return toStringArray(JSON.parse(value));
		} catch {
			return [];
		}
	}
	return [];
}

export type ConsentRequest = {
	clientName: string | null;
	redirect: RedirectView;
};

/**
 * 同意画面に出すクライアントの情報。クライアントが無い・止められている・戻り先が登録外なら null
 * (そのときは許可ボタンを出さない)。名前は自己申告なので、表示は補助にとどめる。
 */
export async function loadConsentRequest(
	db: Database,
	clientId: string,
	redirectUri: string
): Promise<ConsentRequest | null> {
	if (!clientId || !redirectUri) return null;
	const rows = await db
		.select({ name: oauthClient.name, redirectUris: oauthClient.redirectUris, disabled: oauthClient.disabled })
		.from(oauthClient)
		.where(eq(oauthClient.clientId, clientId))
		.limit(1);
	const client = rows[0];
	if (!client || client.disabled) return null;
	if (!isRegisteredRedirect(toStringArray(client.redirectUris), redirectUri)) return null;
	const redirect = redirectView(redirectUri);
	if (!redirect) return null;
	return { clientName: client.name || null, redirect };
}

/** 一覧に出す戻り先の数。超えた分は「ほか n 件」にまとめる */
const LISTED_REDIRECTS = 3;

/** 連携中のアプリの戻り先の見せ方。ホスト名で重複を除き、先頭 3 件と残りの件数 */
export type RedirectsView = { hosts: RedirectView[]; more: number };

export function redirectsView(uris: string[]): RedirectsView {
	const seen = new Set<string>();
	const all: RedirectView[] = [];
	for (const uri of uris) {
		const view = redirectView(uri);
		if (!view || seen.has(view.host)) continue;
		seen.add(view.host);
		all.push(view);
	}
	return { hosts: all.slice(0, LISTED_REDIRECTS), more: Math.max(0, all.length - LISTED_REDIRECTS) };
}

export type Connection = {
	consentId: string;
	clientName: string | null;
	/** 登録された戻り先すべて(hosts が空なら戻り先不明) */
	redirects: RedirectsView;
	/** 許可した日(同意の行を作った時刻、epoch ms) */
	grantedAt: number;
	/** 最後に使った日(リフレッシュトークンの発行の最新、epoch ms)。一度も無ければ null */
	lastUsedAt: number | null;
};

/** 利用者の同意ごとに 1 行。新しく許可した順 */
export async function listConnections(db: Database, actor: Actor): Promise<Connection[]> {
	const lastUsed = db
		.select({
			clientId: oauthRefreshToken.clientId,
			lastUsedAt: max(oauthRefreshToken.createdAt).as('last_used_at')
		})
		.from(oauthRefreshToken)
		.where(eq(oauthRefreshToken.userId, actor.userId))
		.groupBy(oauthRefreshToken.clientId)
		.as('last_used');

	const rows = await db
		.select({
			consentId: oauthConsent.id,
			createdAt: oauthConsent.createdAt,
			name: oauthClient.name,
			redirectUris: oauthClient.redirectUris,
			lastUsedAt: lastUsed.lastUsedAt
		})
		.from(oauthConsent)
		.innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
		.leftJoin(lastUsed, eq(lastUsed.clientId, oauthConsent.clientId))
		.where(eq(oauthConsent.userId, actor.userId))
		.orderBy(desc(oauthConsent.createdAt));

	return rows.map((r) => ({
		consentId: r.consentId,
		clientName: r.name || null,
		redirects: redirectsView(toStringArray(r.redirectUris)),
		grantedAt: r.createdAt.getTime(),
		lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).getTime() : null
	}));
}

/**
 * 連携の解除。その利用者 × クライアントの同意・リフレッシュトークン・アクセストークンを消す。
 * Better Auth の delete-consent は同意しか消さないので自前で消す。
 * /mcp は毎回同意の行を確かめるので、期限内のアクセストークン(JWT)も即座に使えなくなる。
 */
export async function revokeConnection(
	db: Database,
	actor: Actor,
	consentId: string
): Promise<Result<void>> {
	const rows = await db
		.select({ clientId: oauthConsent.clientId })
		.from(oauthConsent)
		.where(and(eq(oauthConsent.id, consentId), eq(oauthConsent.userId, actor.userId)))
		.limit(1);
	const consent = rows[0];
	if (!consent) return err('connection_not_found', '連携が見つかりません(すでに解除されています)');

	const mine = (table: typeof oauthAccessToken | typeof oauthRefreshToken | typeof oauthConsent) =>
		and(eq(table.clientId, consent.clientId), eq(table.userId, actor.userId));
	await db.batch([
		db.delete(oauthAccessToken).where(mine(oauthAccessToken)),
		db.delete(oauthRefreshToken).where(mine(oauthRefreshToken)),
		db.delete(oauthConsent).where(mine(oauthConsent))
	]);
	return ok(undefined);
}
