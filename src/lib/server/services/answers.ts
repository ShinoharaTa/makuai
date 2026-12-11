import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';
import type { Database } from '../db';
import { answers, participants, slots, MARKS, type Mark } from '../db/schema';
import { EVENT_NOT_FOUND_MESSAGE, answerBlockedReason, findEvent } from '../guards';
import { err, ok, type Actor, type Result } from './errors';

export type AnswerResult = {
	savedSlotIds: string[];
	clearedSlotIds: string[];
	// 中止候補への回答(黙って無視)
	ignoredSlotIds: string[];
	// このイベントに無い slotId(保存しない)
	unknownSlotIds: string[];
};

// marks の value は 'yes' | 'maybe' | 'no' | 'clear'('clear' は未回答に戻す)。
// displayName は undefined なら欄なし(表示名を変えない)。
// rejectUnknownSlots: true なら、この調整に無い slotId が 1 つでもあれば何も保存しない(MCP)。
// false(Web)は今までどおり無視して unknownSlotIds で返す
export async function answerEvent(
	db: Database,
	actor: Actor,
	eventId: string,
	input: {
		marks: { slotId: string; value: string }[];
		displayName: string | undefined;
		rejectUnknownSlots?: boolean;
	}
): Promise<Result<AnswerResult>> {
	// ステータス検証はサーバー側が本体(UI の disabled は補助)
	const event = await findEvent(db, eventId);
	if (!event) return err('event_not_found', EVENT_NOT_FOUND_MESSAGE);
	const blocked = answerBlockedReason(event);
	if (blocked) return err('conflict', blocked);

	const slotRows = await db.select().from(slots).where(eq(slots.eventId, event.id));
	const now = new Date();

	const displayName =
		input.displayName === undefined ? undefined : input.displayName.trim().slice(0, 30);

	// 同じ slotId が複数あれば最初の 1 つだけ使う
	const valueBySlot = new Map<string, string>();
	for (const { slotId, value } of input.marks) {
		if (!valueBySlot.has(slotId)) valueBySlot.set(slotId, value);
	}

	const marksToSave: { slotId: string; mark: Mark }[] = [];
	const marksToClear: string[] = [];
	const ignoredSlotIds: string[] = [];
	for (const slot of slotRows) {
		const value = valueBySlot.get(slot.id);
		if (value == null || value === '') continue;
		if (slot.isCancelled) {
			ignoredSlotIds.push(slot.id); // 中止候補への回答は黙って無視
			continue;
		}
		if (value === 'clear') {
			marksToClear.push(slot.id);
			continue;
		}
		const mark = value as Mark;
		if (!MARKS.includes(mark)) {
			return err('invalid', '回答の値が正しくありません');
		}
		marksToSave.push({ slotId: slot.id, mark });
	}
	const knownSlotIds = new Set(slotRows.map((s) => s.id));
	const unknownSlotIds = [...valueBySlot.keys()].filter((id) => !knownSlotIds.has(id));
	if (input.rejectUnknownSlots && unknownSlotIds.length > 0) {
		return err('invalid', 'この調整に無い候補が含まれています(何も保存していません)');
	}

	const findMe = () =>
		db.query.participants.findFirst({
			where: and(eq(participants.eventId, event.id), eq(participants.userId, actor.userId))
		});

	let me = await findMe();
	if (marksToSave.length === 0 && marksToClear.length === 0 && displayName === undefined) {
		return err('invalid', 'どれか1つは回答してください');
	}
	if (!me && marksToSave.length === 0) {
		return err('invalid', '○△× を 1 つ以上選んでから参加表明してください');
	}
	if (!me) {
		await db
			.insert(participants)
			.values({
				id: nanoid(21),
				eventId: event.id,
				userId: actor.userId,
				displayName: displayName || null,
				createdAt: now
			})
			.onConflictDoNothing();
		me = await findMe();
		if (!me) return err('internal', '参加登録に失敗しました。もう一度お試しください');
	} else if (displayName !== undefined && (displayName || null) !== me.displayName) {
		await db
			.update(participants)
			.set({ displayName: displayName || null })
			.where(eq(participants.id, me.id));
	}
	const participantId = me.id;

	const statements = [
		...marksToSave.map(({ slotId, mark }) =>
			db
				.insert(answers)
				.values({ id: nanoid(21), participantId, slotId, mark, updatedAt: now })
				.onConflictDoUpdate({
					target: [answers.participantId, answers.slotId],
					set: { mark, updatedAt: now }
				})
		),
		// 「未回答に戻す」は行ごと削除(未回答と同じ状態に戻す)
		...marksToClear.map((slotId) =>
			db
				.delete(answers)
				.where(and(eq(answers.participantId, participantId), eq(answers.slotId, slotId)))
		)
	];
	if (statements.length > 0) {
		await db.batch([statements[0], ...statements.slice(1)]);
	}

	return ok({
		savedSlotIds: marksToSave.map((m) => m.slotId),
		clearedSlotIds: marksToClear,
		ignoredSlotIds,
		unknownSlotIds
	});
}

// イベントから退出(participant 削除。回答も cascade で消える)。
// 自分のデータの撤回なのでステータスに関わらずいつでも可。
export async function leaveEvent(
	db: Database,
	actor: Actor,
	eventId: string
): Promise<Result<void>> {
	const event = await findEvent(db, eventId);
	if (!event) return err('event_not_found', EVENT_NOT_FOUND_MESSAGE);
	const me = await db.query.participants.findFirst({
		where: and(eq(participants.eventId, event.id), eq(participants.userId, actor.userId))
	});
	if (!me) return err('conflict', 'この調整には参加していません');
	await db.delete(participants).where(eq(participants.id, me.id));
	return ok(undefined);
}
