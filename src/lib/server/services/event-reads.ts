import { and, count, eq, inArray } from 'drizzle-orm';
import type { Database } from '../db';
import { participants } from '../db/schema';
import { loadDashboard, type DashboardEvent } from '../dashboard';
import { loadEventDetail, type EventDetail } from '../events';
import { isGroupMember } from '../groups';
import { EVENT_NOT_FOUND_MESSAGE, findEvent, isOwner, type EventRow } from '../guards';
import { err, ok, type Actor, type Result } from './errors';

// 読み取り(MCP の list_my_events / get_event と、answer_event の読める範囲の確認)。書込はしない。

/** 自分とその調整の関係。主催 > 回答者 > グループ宛で見えているだけ、の順で 1 つ */
export type EventRole = 'owner' | 'participant' | 'group';

export type MyEventSummary = DashboardEvent & { role: EventRole; participantCount: number };

function roleOf(isOwnerFlag: boolean, isParticipant: boolean): EventRole {
	if (isOwnerFlag) return 'owner';
	if (isParticipant) return 'participant';
	return 'group';
}

// ダッシュボードと同じ範囲(主催・参加・自分がメンバーのグループ宛)。
// includePast が false なら、確定日が過去(JST)の調整を除く
export async function listMyEvents(
	db: Database,
	actor: Actor,
	opts: { includePast: boolean }
): Promise<MyEventSummary[]> {
	const all = await loadDashboard(db, actor.userId);
	const list = opts.includePast ? all : all.filter((e) => !e.confirmed?.isPast);
	if (list.length === 0) return [];

	const counts = await db
		.select({ eventId: participants.eventId, value: count() })
		.from(participants)
		.where(
			inArray(
				participants.eventId,
				list.map((e) => e.id)
			)
		)
		.groupBy(participants.eventId);
	const countById = new Map(counts.map((c) => [c.eventId, c.value]));

	return list
		.sort((a, b) => b.createdAt - a.createdAt)
		.map((e) => ({
			...e,
			role: roleOf(e.isOwner, e.isParticipant),
			participantCount: countById.get(e.id) ?? 0
		}));
}

// 自分が主催・参加しているか、自分がメンバーのグループ宛の調整だけを返す(get_event・answer_event の読める範囲)。
// 見えない調整は、存在しないときと同じエラーにする(ID の有無を区別させない)
export async function findVisibleEvent(
	db: Database,
	actor: Actor,
	eventId: string
): Promise<Result<{ event: EventRow; role: EventRole }>> {
	const event = await findEvent(db, eventId);
	if (!event) return err('event_not_found', EVENT_NOT_FOUND_MESSAGE);

	const owner = isOwner(event, actor.userId);
	const joined = await db.query.participants.findFirst({
		columns: { id: true },
		where: and(eq(participants.eventId, event.id), eq(participants.userId, actor.userId))
	});
	if (!owner && !joined) {
		const viaGroup = event.groupId ? await isGroupMember(db, event.groupId, actor.userId) : false;
		if (!viaGroup) return err('event_not_found', EVENT_NOT_FOUND_MESSAGE);
	}
	return ok({ event, role: roleOf(owner, Boolean(joined)) });
}

export async function loadVisibleEvent(
	db: Database,
	actor: Actor,
	eventId: string
): Promise<Result<{ event: EventRow; role: EventRole; detail: EventDetail }>> {
	const r = await findVisibleEvent(db, actor, eventId);
	if (!r.ok) return r;
	const detail = await loadEventDetail(db, r.value.event.id);
	return ok({ ...r.value, detail });
}
