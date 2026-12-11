import { and, count, desc, eq, gte, lt } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { Database } from '../db';
import { events, mcpAudit, type McpAuditOutcome } from '../db/schema';
import type { Actor } from './errors';

// MCP の書込ツールの記録(mcp_audit)と、それを使った書込のレート制限。
// 記録するのは利用者・クライアント・ツール名・調整の ID・結果・時刻だけ(引数や文言は残さない)。

/** 記録を残す期間。これより古い行は書くついでに消す */
export const AUDIT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** 書込のレート制限: 利用者ごとに、この窓の中の記録が上限以上なら拒否する */
export const WRITE_RATE_WINDOW_MS = 60 * 1000;
export const WRITE_RATE_LIMIT = 20;
/** 設定画面に出す件数 */
export const RECENT_WRITES = 10;

export type AuditEntry = {
	userId: string;
	clientId: string;
	tool: string;
	eventId: string | null;
	outcome: McpAuditOutcome;
};

/** 直近 60 秒の記録が 20 件以上なら true(拒否は記録しないので、拒否が続いても窓は延びない) */
export async function isWriteRateLimited(db: Database, userId: string, now: number): Promise<boolean> {
	const rows = await db
		.select({ value: count() })
		.from(mcpAudit)
		.where(and(eq(mcpAudit.userId, userId), gte(mcpAudit.createdAt, new Date(now - WRITE_RATE_WINDOW_MS))));
	return (rows[0]?.value ?? 0) >= WRITE_RATE_LIMIT;
}

/** 1 行記録し、90 日より古い行を消す(Cron は使わない) */
export async function recordAudit(db: Database, entry: AuditEntry, now: number): Promise<void> {
	await db.batch([
		db.insert(mcpAudit).values({ id: nanoid(21), ...entry, createdAt: new Date(now) }),
		db.delete(mcpAudit).where(lt(mcpAudit.createdAt, new Date(now - AUDIT_TTL_MS)))
	]);
}

export type RecentWrite = {
	id: string;
	tool: string;
	outcome: McpAuditOutcome;
	createdAt: number;
	/** 調整(見えない・存在しない調整への呼び出し、消された調整は null) */
	event: { id: string; title: string } | null;
};

/** 設定画面の「書き込みの記録」。新しい順に 10 件 */
export async function listRecentWrites(db: Database, actor: Actor): Promise<RecentWrite[]> {
	const rows = await db
		.select({
			id: mcpAudit.id,
			tool: mcpAudit.tool,
			outcome: mcpAudit.outcome,
			createdAt: mcpAudit.createdAt,
			eventId: events.id,
			title: events.title
		})
		.from(mcpAudit)
		.leftJoin(events, eq(events.id, mcpAudit.eventId))
		.where(eq(mcpAudit.userId, actor.userId))
		.orderBy(desc(mcpAudit.createdAt))
		.limit(RECENT_WRITES);
	return rows.map((r) => ({
		id: r.id,
		tool: r.tool,
		outcome: r.outcome,
		createdAt: r.createdAt.getTime(),
		event: r.eventId && r.title != null ? { id: r.eventId, title: r.title } : null
	}));
}
