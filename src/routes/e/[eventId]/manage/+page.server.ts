import { fail, redirect } from '@sveltejs/kit';
import { actionFailure } from '$lib/server/action-failure';
import { loadEventDetail } from '$lib/server/events';
import { loadEventOr404, requireOwner, type EventRow } from '$lib/server/guards';
import { redirectToLogin } from '$lib/server/redirect';
import type { EventStatus } from '$lib/server/db/schema';
import {
	confirmSlot,
	deleteEvent,
	setEventStatus,
	unconfirmEvent,
	updateEventInfo
} from '$lib/server/services/events';
import { addSlot, cancelSlot, restoreSlot, updateSlot } from '$lib/server/services/slots';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

async function loadOwnedEvent(e: Pick<RequestEvent, 'locals' | 'params' | 'url'>): Promise<EventRow> {
	if (!e.locals.user) redirectToLogin(e.url.pathname);
	const event = await loadEventOr404(e.locals.db, e.params.eventId);
	requireOwner(event, e.locals.user);
	return event;
}

export const load: PageServerLoad = async (e) => {
	const event = await loadOwnedEvent(e);
	const detail = await loadEventDetail(e.locals.db, event.id);
	return {
		event: {
			id: event.id,
			title: event.title,
			venue: event.venue,
			memo: event.memo,
			status: event.status,
			confirmedSlotId: event.confirmedSlotId
		},
		detail
	};
};

type ActionEvent = Pick<RequestEvent, 'locals' | 'params' | 'url'>;

// ログイン済みの本人。未ログインならログインへ
function actorOf(e: ActionEvent) {
	if (!e.locals.user) redirectToLogin(e.url.pathname);
	return { userId: e.locals.user.id };
}

function slotInputOf(form: FormData) {
	return {
		date: String(form.get('date') ?? ''),
		startTime: String(form.get('start_time') ?? ''),
		label: String(form.get('label') ?? '')
	};
}

// open ⇄ suspended のトグル
async function setStatus(e: ActionEvent, to: EventStatus) {
	const r = await setEventStatus(e.locals.db, actorOf(e), e.params.eventId, to);
	if (!r.ok) return actionFailure(r.error);
	if (!r.value.changed) {
		return fail(409, { message: `すでに「${to === 'open' ? '募集OK' : '募集停止'}」になっています` });
	}
	return { success: true };
}

export const actions: Actions = {
	suspend: (e) => setStatus(e, 'suspended'),
	reopen: (e) => setStatus(e, 'open'),

	// 確定はステータスと独立。確定しても回答は止まらず、変更・解除も可能
	confirm: async (e) => {
		const actor = actorOf(e);
		const form = await e.request.formData();
		const slotId = String(form.get('slot_id') ?? '');
		const r = await confirmSlot(e.locals.db, actor, e.params.eventId, slotId);
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	unconfirm: async (e) => {
		const r = await unconfirmEvent(e.locals.db, actorOf(e), e.params.eventId);
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	updateInfo: async (e) => {
		const actor = actorOf(e);
		const form = await e.request.formData();
		const r = await updateEventInfo(e.locals.db, actor, e.params.eventId, {
			title: String(form.get('title') ?? ''),
			venue: String(form.get('venue') ?? ''),
			memo: String(form.get('memo') ?? '')
		});
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	addSlot: async (e) => {
		const actor = actorOf(e);
		const form = await e.request.formData();
		const r = await addSlot(e.locals.db, actor, e.params.eventId, slotInputOf(form));
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	updateSlot: async (e) => {
		const actor = actorOf(e);
		const form = await e.request.formData();
		const slotId = String(form.get('slot_id') ?? '');
		const r = await updateSlot(e.locals.db, actor, e.params.eventId, slotId, slotInputOf(form));
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	cancelSlot: async (e) => {
		const actor = actorOf(e);
		const form = await e.request.formData();
		const slotId = String(form.get('slot_id') ?? '');
		const r = await cancelSlot(e.locals.db, actor, e.params.eventId, slotId);
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	restoreSlot: async (e) => {
		const actor = actorOf(e);
		const form = await e.request.formData();
		const slotId = String(form.get('slot_id') ?? '');
		const r = await restoreSlot(e.locals.db, actor, e.params.eventId, slotId);
		if (!r.ok) return actionFailure(r.error);
		return { success: true };
	},

	// イベント削除。候補・参加者・回答も cascade で消える(復元不可)
	deleteEvent: async (e) => {
		const r = await deleteEvent(e.locals.db, actorOf(e), e.params.eventId);
		if (!r.ok) return actionFailure(r.error);
		redirect(303, '/');
	}
};
