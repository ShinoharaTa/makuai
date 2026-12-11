import { asc, count, eq } from 'drizzle-orm';
import { googleCalendarUrl } from '$lib/ics';
import { suggestMarks } from '$lib/rules';
import { fetchBusyWindows, hasCalendarConnection } from '$lib/server/calendar';
import { isGroupMember } from '$lib/server/groups';
import { groups } from '$lib/server/db/schema';
import { loadEventDetail } from '$lib/server/events';
import { answerBlockedReason, loadEventOr404 } from '$lib/server/guards';
import { actionFailure } from '$lib/server/action-failure';
import { redirectToLogin } from '$lib/server/redirect';
import { ngRules, participants, slots, type Mark } from '$lib/server/db/schema';
import { answerEvent, leaveEvent } from '$lib/server/services/answers';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const db = locals.db;
	const event = await loadEventOr404(db, params.eventId);

	// 未ログインでもティーザー(タイトル・会場・候補の日時・件数)と OGP は見せる。
	// 候補は日時・ラベル・中止だけ(内部 ID は出さない)。回答状況・メンバー・メモはログイン後のみ。
	if (!locals.user) {
		const teaserSlots = await db
			.select({
				date: slots.date,
				startTime: slots.startTime,
				label: slots.label,
				isCancelled: slots.isCancelled
			})
			.from(slots)
			.where(eq(slots.eventId, event.id))
			.orderBy(asc(slots.date), asc(slots.startTime), asc(slots.label));
		const slotCount = teaserSlots.filter((s) => !s.isCancelled).length;
		const [{ value: participantCount }] = await db
			.select({ value: count() })
			.from(participants)
			.where(eq(participants.eventId, event.id));
		return {
			authed: false as const,
			event: {
				id: event.id,
				title: event.title,
				venue: event.venue,
				status: event.status
			},
			slots: teaserSlots,
			slotCount,
			participantCount
		};
	}

	const detail = await loadEventDetail(db, params.eventId);

	const myParticipant = detail.participants.find((p) => p.userId === locals.user!.id);
	const myMarks: Record<string, Mark> = myParticipant ? (detail.marks[myParticipant.id] ?? {}) : {};

	// 常設NGルール+カレンダー空き状況による下書き提案。未回答の有効スロットにだけ提案し、
	// 保存は本人の送信まで行わない(自動確定させない)
	const myRules = await db.select().from(ngRules).where(eq(ngRules.userId, locals.user!.id));
	const unanswered = detail.slots.filter((s) => !s.isCancelled && !myMarks[s.id]);

	// カレンダー連携済みなら候補期間の busy を取得(保存はしない)。
	// 取得失敗は本人にだけ知らせる(calendarError)
	const calendarConnected = await hasCalendarConnection(db, locals.user!.id);
	let busy = null;
	let calendarError = false;
	if (unanswered.length > 0 && calendarConnected) {
		const dates = unanswered.map((s) => s.date).sort();
		busy = await fetchBusyWindows(
			locals.auth,
			db,
			locals.user!.id,
			`${dates[0]}T00:00:00+09:00`,
			`${dates[dates.length - 1]}T23:59:59+09:00`
		);
		calendarError = busy === null;
	}

	const suggestions = suggestMarks(
		unanswered.map((s) => ({ id: s.id, date: s.date, startTime: s.startTime })),
		myRules,
		busy
	);

	const confirmedSlot = event.confirmedSlotId
		? detail.slots.find((s) => s.id === event.confirmedSlotId)
		: undefined;

	// グループ名はメンバーにのみ表示(ゲストにはグループの存在を見せない)
	let group: { id: string; name: string } | null = null;
	if (event.groupId && (await isGroupMember(db, event.groupId, locals.user!.id))) {
		const row = await db.query.groups.findFirst({ where: eq(groups.id, event.groupId) });
		if (row) group = { id: row.id, name: row.name };
	}

	return {
		authed: true as const,
		myParticipantId: myParticipant?.id ?? null,
		group,
		suggestions,
		calendarError,
		// 自動下書きの材料(ルール or カレンダー)を持っているか。初回ナッジに使う
		hasAutoSetup: myRules.length > 0 || calendarConnected,
		googleCalendarUrl: confirmedSlot
			? googleCalendarUrl({
					uid: event.id,
					title: event.title,
					venue: event.venue,
					memo: event.memo,
					date: confirmedSlot.date,
					startTime: confirmedSlot.startTime,
					url: `${url.origin}/e/${event.id}`
				})
			: null,
		myDisplayName: myParticipant?.hasCustomName ? myParticipant.name : '',
		event: {
			id: event.id,
			title: event.title,
			venue: event.venue,
			memo: event.memo,
			status: event.status,
			confirmedSlotId: event.confirmedSlotId
		},
		detail,
		isOwner: event.ownerId === locals.user!.id,
		hasAnswered: Boolean(myParticipant),
		myMarks,
		blockedReason: answerBlockedReason(event)
	};
};

export const actions: Actions = {
	answer: async ({ locals, params, request, url }) => {
		if (!locals.user) redirectToLogin(url.pathname);

		// slot_<id> を { slotId, value } に。同じキーは最初の 1 つだけ(form.get と同じ)、空値は未回答扱い
		const form = await request.formData();
		const marks: { slotId: string; value: string }[] = [];
		const seen = new Set<string>();
		for (const [key, value] of form.entries()) {
			if (!key.startsWith('slot_') || seen.has(key)) continue;
			seen.add(key);
			if (value === '') continue;
			marks.push({ slotId: key.slice(5), value: String(value) });
		}
		const displayNameRaw = form.get('display_name');

		const r = await answerEvent(locals.db, { userId: locals.user.id }, params.eventId, {
			marks,
			displayName: displayNameRaw == null ? undefined : String(displayNameRaw)
		});
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	// イベントから退出(participant 削除。回答も cascade で消える)。
	// 自分のデータの撤回なのでステータスに関わらずいつでも可。
	leave: async ({ locals, params, url }) => {
		if (!locals.user) redirectToLogin(url.pathname);
		const r = await leaveEvent(locals.db, { userId: locals.user.id }, params.eventId);
		if (!r.ok) return actionFailure(r.error);
		return { success: true, left: true };
	}
};
