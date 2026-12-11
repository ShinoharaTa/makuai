import { and, asc, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Database } from '../db';
import {
	oauthAccessToken,
	oauthClient,
	oauthClientResource,
	oauthConsent,
	oauthRefreshToken,
	oauthRegisterLog
} from '../db/schema';

// 未使用クライアントの掃除。表が増えるのは登録のときだけなので、登録が成功したついでに呼ぶ
// (hooks.server.ts)。Cron は使わない。

/** 登録から何日たった未使用クライアントを消すか */
export const UNUSED_CLIENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 登録記録を残す期間(レート制限の最長の窓と同じ) */
export const REGISTER_LOG_TTL_MS = 24 * 60 * 60 * 1000;
const CLIENT_BATCH = 50;
const EXPIRED_REFRESH_BATCH = 200;

/**
 * 消す対象: 持ち主なし(user_id IS NULL)・登録から 7 日超・生きているリフレッシュトークンが無いクライアント。
 * あわせて 24 時間より古い登録記録と、期限切れのリフレッシュトークンを消す。
 * 外部キーの連鎖には頼らず、子の表から明示して 1 つの batch で消す。
 */
export async function cleanupOAuthClients(db: Database, now: number): Promise<void> {
	const nowDate = new Date(now);
	const stale = await db
		.select({ clientId: oauthClient.clientId })
		.from(oauthClient)
		.where(
			and(
				isNull(oauthClient.userId),
				lt(oauthClient.createdAt, new Date(now - UNUSED_CLIENT_TTL_MS)),
				sql`NOT EXISTS (SELECT 1 FROM ${oauthRefreshToken} WHERE ${oauthRefreshToken.clientId} = ${oauthClient.clientId} AND ${oauthRefreshToken.expiresAt} > ${now} AND ${oauthRefreshToken.revoked} IS NULL)`
			)
		)
		.orderBy(asc(oauthClient.createdAt))
		.limit(CLIENT_BATCH);
	const ids = stale.map((r) => r.clientId);

	const expiredRefresh = db
		.select({ id: oauthRefreshToken.id })
		.from(oauthRefreshToken)
		.where(lt(oauthRefreshToken.expiresAt, nowDate))
		.orderBy(asc(oauthRefreshToken.expiresAt))
		.limit(EXPIRED_REFRESH_BATCH);

	const clientDeletes =
		ids.length > 0
			? [
					db.delete(oauthAccessToken).where(inArray(oauthAccessToken.clientId, ids)),
					db.delete(oauthRefreshToken).where(inArray(oauthRefreshToken.clientId, ids)),
					db.delete(oauthConsent).where(inArray(oauthConsent.clientId, ids)),
					db.delete(oauthClientResource).where(inArray(oauthClientResource.clientId, ids)),
					db.delete(oauthClient).where(inArray(oauthClient.clientId, ids))
				]
			: [];

	await db.batch([
		db.delete(oauthRegisterLog).where(lt(oauthRegisterLog.createdAt, new Date(now - REGISTER_LOG_TTL_MS))),
		db.delete(oauthAccessToken).where(inArray(oauthAccessToken.refreshId, expiredRefresh)),
		db.delete(oauthRefreshToken).where(inArray(oauthRefreshToken.id, expiredRefresh)),
		...clientDeletes
	]);
}
