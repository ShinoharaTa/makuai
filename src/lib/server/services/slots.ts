import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { Database } from '../db';
import { slots } from '../db/schema';
import { slotEditBlockedReason } from '../guards';
import { err, ok, type Actor, type Result } from './errors';
import { loadOwnedEvent } from './events';

export type SlotInput = { date: string; startTime: string; label: string };

export function validateSlotInput(raw: SlotInput): SlotInput | string {
	const date = raw.date.trim();
	const startTime = raw.startTime.trim();
	const label = raw.label.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '日付が正しくありません';
	if (!/^\d{2}:\d{2}$/.test(startTime)) return '開始時間が正しくありません';
	if (label.length > 30) return 'ラベルが長すぎます';
	return { date, startTime, label };
}

export async function addSlot(
	db: Database,
	actor: Actor,
	eventId: string,
	raw: SlotInput
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	const event = owned.value;
	const input = validateSlotInput(raw);
	if (typeof input === 'string') return err('invalid', input);

	try {
		await db.insert(slots).values({
			id: nanoid(21),
			eventId: event.id,
			date: input.date,
			startTime: input.startTime,
			label: input.label,
			createdAt: new Date()
		});
	} catch {
		return err('invalid', '同じ日時・ラベルの候補がすでにあります');
	}
	return ok(undefined);
}

export async function updateSlot(
	db: Database,
	actor: Actor,
	eventId: string,
	slotId: string,
	raw: SlotInput
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	const event = owned.value;
	const blocked = slotEditBlockedReason(event);
	if (blocked) return err('conflict', blocked);

	const input = validateSlotInput(raw);
	if (typeof input === 'string') return err('invalid', input);

	try {
		await db
			.update(slots)
			.set({ date: input.date, startTime: input.startTime, label: input.label })
			.where(and(eq(slots.id, slotId), eq(slots.eventId, event.id)));
	} catch {
		return err('invalid', '同じ日時・ラベルの候補がすでにあります');
	}
	return ok(undefined);
}

export async function cancelSlot(
	db: Database,
	actor: Actor,
	eventId: string,
	slotId: string
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	const event = owned.value;
	// 確定中の候補を中止すると表示が矛盾するため、先に確定解除を求める
	if (event.confirmedSlotId === slotId) {
		return err('conflict', 'この候補は確定中です。先に確定を解除してください');
	}
	await db
		.update(slots)
		.set({ isCancelled: true })
		.where(and(eq(slots.id, slotId), eq(slots.eventId, event.id)));
	return ok(undefined);
}

export async function restoreSlot(
	db: Database,
	actor: Actor,
	eventId: string,
	slotId: string
): Promise<Result<void>> {
	const owned = await loadOwnedEvent(db, actor, eventId);
	if (!owned.ok) return owned;
	await db
		.update(slots)
		.set({ isCancelled: false })
		.where(and(eq(slots.id, slotId), eq(slots.eventId, owned.value.id)));
	return ok(undefined);
}
