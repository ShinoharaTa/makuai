import type { AnswerResult } from '../services/answers';
import type { MyEventSummary, EventRole } from '../services/event-reads';
import type { EventDetail } from '../events';
import type { EventRow } from '../guards';
import type { EventStatus, Mark } from '../db/schema';

// MCP のツール結果を組み立てる。利用者が書いた文字列(タイトル・会場・メモ・ラベル・名前)は
// モデルに読まれるので、決まったフィールドにだけ置き、整えてから返す(プロンプトインジェクション対策)。
// オブジェクトを展開して流さず、返す項目を列挙する(内部の user id・アイコン URL・メールを出さない)。

export const TIMEZONE = 'Asia/Tokyo';

/** 自由文の長さ(文字) */
export const TEXT_LIMITS = { title: 100, venue: 100, memo: 500, label: 30, name: 30 } as const;

// 改行・行/段落区切りは空白に、それ以外の制御文字・書式文字(ゼロ幅・双方向制御を含む)は除く。
// ZWJ(U+200D)だけは残す(合成絵文字が壊れないように)
const LINE_BREAKS = /[\r\n\u0085\u2028\u2029]+/g;
const INVISIBLE_CHARS = /(?!\u200d)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export function cleanText(value: string, max: number): string {
	const chars = [...value.replace(LINE_BREAKS, ' ').replace(INVISIBLE_CHARS, '').replace(/ {2,}/g, ' ').trim()];
	return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

function cleanOptional(value: string | null, max: number): string | null {
	if (value == null) return null;
	return cleanText(value, max) || null;
}

export type ListedEvent = {
	event_id: string;
	title: string;
	status: EventStatus;
	my_role: EventRole;
	/** 確定した候補(未確定なら null) */
	confirmed: { date: string; start_time: string; label: string } | null;
	/** 中止を除いた候補の数 */
	slot_count: number;
	/** 回答した人数 */
	participant_count: number;
};

export function listOutput(events: MyEventSummary[]): { timezone: string; events: ListedEvent[] } {
	return {
		timezone: TIMEZONE,
		events: events.map((e) => ({
			event_id: e.id,
			title: cleanText(e.title, TEXT_LIMITS.title),
			status: e.status,
			my_role: e.role,
			confirmed: e.confirmed
				? {
						date: e.confirmed.date,
						start_time: e.confirmed.startTime,
						label: cleanText(e.confirmed.label, TEXT_LIMITS.label)
					}
				: null,
			slot_count: e.activeSlots.length,
			participant_count: e.participantCount
		}))
	};
}

export type EventOutput = {
	event_id: string;
	timezone: string;
	title: string;
	venue: string | null;
	memo: string | null;
	status: EventStatus;
	my_role: EventRole;
	confirmed_slot_id: string | null;
	slots: {
		slot_id: string;
		date: string;
		start_time: string;
		label: string;
		cancelled: boolean;
		counts: { yes: number; maybe: number; no: number };
	}[];
	participants: { name: string; answers: Record<string, Mark> }[];
	/** 自分の回答(slot_id -> mark)。回答していなければ null */
	my_answers: Record<string, Mark> | null;
};

export function eventOutput(
	event: EventRow,
	role: EventRole,
	detail: EventDetail,
	userId: string
): EventOutput {
	const me = detail.participants.find((p) => p.userId === userId);
	return {
		event_id: event.id,
		timezone: TIMEZONE,
		title: cleanText(event.title, TEXT_LIMITS.title),
		venue: cleanOptional(event.venue, TEXT_LIMITS.venue),
		memo: cleanOptional(event.memo, TEXT_LIMITS.memo),
		status: event.status,
		my_role: role,
		confirmed_slot_id: event.confirmedSlotId,
		slots: detail.slots.map((s) => ({
			slot_id: s.id,
			date: s.date,
			start_time: s.startTime,
			label: cleanText(s.label, TEXT_LIMITS.label),
			cancelled: s.isCancelled,
			counts: { ...(detail.counts[s.id] ?? { yes: 0, maybe: 0, no: 0 }) }
		})),
		participants: detail.participants.map((p) => ({
			name: cleanText(p.name, TEXT_LIMITS.name),
			answers: { ...(detail.marks[p.id] ?? {}) }
		})),
		my_answers: me ? { ...(detail.marks[me.id] ?? {}) } : null
	};
}

export type AnswerOutput = {
	event_id: string;
	/** ○△× を保存した候補 */
	saved_slot_ids: string[];
	/** 未回答に戻した候補 */
	cleared_slot_ids: string[];
	/** 中止された候補(保存していない) */
	ignored_slot_ids: string[];
};

export function answerOutput(eventId: string, result: AnswerResult): AnswerOutput {
	return {
		event_id: eventId,
		saved_slot_ids: [...result.savedSlotIds],
		cleared_slot_ids: [...result.clearedSlotIds],
		ignored_slot_ids: [...result.ignoredSlotIds]
	};
}
