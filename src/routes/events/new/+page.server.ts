import { redirect } from '@sveltejs/kit';
import { actionFailure } from '$lib/server/action-failure';
import { loadMyGroups } from '$lib/server/groups';
import { redirectToLogin } from '$lib/server/redirect';
import { createEvent } from '$lib/server/services/events';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirectToLogin(url.pathname);
	return {
		myGroups: await loadMyGroups(locals.db, locals.user!.id),
		preselectedGroupId: url.searchParams.get('group')
	};
};

export const actions: Actions = {
	create: async ({ locals, request, url }) => {
		if (!locals.user) redirectToLogin(url.pathname);

		const form = await request.formData();
		const dates = form.getAll('slot_date').map(String);
		const times = form.getAll('slot_time').map(String);
		const labels = form.getAll('slot_label').map(String);

		const r = await createEvent(
			locals.db,
			{ userId: locals.user.id },
			{
				title: String(form.get('title') ?? ''),
				venue: String(form.get('venue') ?? ''),
				memo: String(form.get('memo') ?? ''),
				groupId: String(form.get('group_id') ?? ''),
				// 空行込みでそのまま渡す(行番号をエラー文言に使うため)
				slotRows: dates.map((date, i) => ({
					date,
					startTime: times[i] ?? '',
					label: labels[i] ?? ''
				}))
			}
		);
		if (!r.ok) return actionFailure(r.error);

		// 作成直後だけ共有カードの文言を変える(表示後にクライアントで ?created=1 を消す)
		redirect(303, `/e/${r.value.eventId}?created=1`);
	}
};
