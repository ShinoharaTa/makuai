import { redirect } from '@sveltejs/kit';
import { oauthContinuePath, safeRedirectTo } from '$lib/server/redirect';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	// MCP クライアントの認可の途中で来たときは、ログイン後に認可の続きへ戻る
	const redirectTo = oauthContinuePath(url) ?? safeRedirectTo(url.searchParams.get('redirectTo'));
	if (locals.user) {
		redirect(303, redirectTo);
	}
	return { redirectTo, oauth: redirectTo.startsWith('/api/auth/oauth2/') };
};
