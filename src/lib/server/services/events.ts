import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { Database } from '../db';
import { events, slots, type EventStatus } from '../db/schema';
import { isGroupMember } from '../groups';
import {
	EVENT_NOT_FOUND_MESSAGE,
	NOT_OWNER_MESSAGE,
	findEvent,
	isOwner,
	type EventRow
} from '../guards';
import { err, ok, type Actor, type Result } from './errors';

export async function loadOwnedEvent(
	db: Database,
	actor: Actor,
	eventId: string
): Promise<Result<EventRow>> {
	const event = await findEvent(db, eventId);
	if (!event) return err('event_not_found', EVENT_NOT_FOUND_MESSAGE);
	if (!isOwner(event, actor.userId)) return err('not_owner', NOT_OWNER_MESSAGE);
	return ok(event);
}

// open ⇄ suspended のトグル。現在値を WHERE に含め、同時操作での二重適用を防ぐ。
// すでに to なら何もせず changed: false(409 の文言はルート側で組み立てる)
export async function setEventStatus(
	db: Database,
	actor: Actor,
	eventId: string,
	to: EventStatus
): Promise<Result<{ changed: boolean }>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	const event = owned.value;
	if (event.status === to) return ok({ changed: false });
	await db
		.update(events)
		.set({ status: to, updatedAt: new Date() })
		.where(and(eq(events.id, event.id), eq(events.status, event.status)));
	return ok({ changed: true });
}

// 確定はステータスと独立。確定しても回答は止まらず、変更・解除も可能
export async function confirmSlot(
	db: Database,
	actor: Actor,
	eventId: string,
	slotId: string
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	const event = owned.value;
	const slot = await db.query.slots.findFirst({
		where: and(eq(slots.id, slotId), eq(slots.eventId, event.id))
	});
	if (!slot) return err('invalid', '確定する候補を選んでください');
	if (slot.isCancelled) return err('conflict', '中止した候補は確定できません');

	await db
		.update(events)
		.set({ confirmedSlotId: slot.id, updatedAt: new Date() })
		.where(eq(events.id, event.id));
	return ok(undefined);
}

export async function unconfirmEvent(
	db: Database,
	actor: Actor,
	eventId: string
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	const event = owned.value;
	if (!event.confirmedSlotId) return err('conflict', 'まだ確定していません');
	await db
		.update(events)
		.set({ confirmedSlotId: null, updatedAt: new Date() })
		.where(eq(events.id, event.id));
	return ok(undefined);
}

export async function updateEventInfo(
	db: Database,
	actor: Actor,
	eventId: string,
	input: { title: string; venue: string; memo: string }
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	const event = owned.value;
	const title = input.title.trim();
	const venue = input.venue.trim();
	const memo = input.memo.trim();
	if (!title) return err('invalid', 'タイトルを入力してください');

	await db
		.update(events)
		.set({ title, venue: venue || null, memo: memo || null, updatedAt: new Date() })
		.where(eq(events.id, event.id));
	return ok(undefined);
}

// イベント削除。候補・参加者・回答も cascade で消える(復元不可)
export async function deleteEvent(
	db: Database,
	actor: Actor,
	eventId: string
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	await db.delete(events).where(eq(events.id, owned.value.id));
	return ok(undefined);
}

export type SlotRowInput = { date: string; startTime: string; label: string };

// 作成フォームの候補行を検証する。空行は読み飛ばし、エラーの番号は空行込みの行番号。
// 検証済みの配列か、エラー文言を返す
export function parseSlotRows(rows: SlotRowInput[]): SlotRowInput[] | string {
	const slotInputs: SlotRowInput[] = [];
	for (let i = 0; i < rows.length; i++) {
		const date = rows[i].date.trim();
		const startTime = rows[i].startTime.trim();
		const label = rows[i].label.trim();
		if (!date && !startTime) continue; // 空行はスキップ
		if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
			return `候補 ${i + 1} の日付が正しくありません`;
		}
		if (!startTime || !/^\d{2}:\d{2}$/.test(startTime)) {
			return `候補 ${i + 1} の開始時間が正しくありません`;
		}
		slotInputs.push({ date, startTime, label });
	}

	if (slotInputs.length === 0) {
		return '候補の日時(日付と開始時間)を1つ以上入れてください';
	}

	const seen = new Set<string>();
	for (const s of slotInputs) {
		const key = `${s.date} ${s.startTime} ${s.label}`;
		if (seen.has(key)) {
			return `同じ候補が重複しています: ${key}`;
		}
		seen.add(key);
	}
	return slotInputs;
}

export async function createEvent(
	db: Database,
	actor: Actor,
	input: { title: string; venue: string; memo: string; groupId: string; slotRows: SlotRowInput[] }
): Promise<Result<{ eventId: string }>> {
	const title = input.title.trim();
	const venue = input.venue.trim();
	const memo = input.memo.trim();
	const groupId = input.groupId.trim() || null;

	if (!title) {
		return err('invalid', 'タイトルを入力してください');
	}

	// グループ宛はメンバーのみ作成可(管理者でなくてもよい)
	if (groupId && !(await isGroupMember(db, groupId, actor.userId))) {
		return err('group_forbidden', 'このグループには調整を作れません');
	}

	const slotInputs = parseSlotRows(input.slotRows);
	if (typeof slotInputs === 'string') return err('invalid', slotInputs);

	const now = new Date();
	const eventId = nanoid(21);
	await db.batch([
		db.insert(events).values({
			id: eventId,
			ownerId: actor.userId,
			groupId,
			title,
			venue: venue || null,
			memo: memo || null,
			status: 'open',
			createdAt: now,
			updatedAt: now
		}),
		db.insert(slots).values(
			slotInputs.map((s) => ({
				id: nanoid(21),
				eventId,
				date: s.date,
				startTime: s.startTime,
				label: s.label,
				createdAt: now
			}))
		)
	]);

	return ok({ eventId });
}
