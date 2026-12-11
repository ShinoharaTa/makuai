import { and, eq } from 'drizzle-orm';
import type { BusyWindow } from '$lib/rules';
import type { Auth } from './auth';
import type { Database } from './db';
import { account } from './db/schema';

// FreeBusy(空き/埋まりの時間帯)だけを読むスコープ。
// 予定のタイトル・内容・場所は取得すらしない(REQUIREMENTS プライバシー原則)
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.freebusy';

// ユーザーの Google アカウント行(account 表)。無ければ null
export async function findGoogleAccount(db: Database, userId: string) {
	const row = await db.query.account.findFirst({
		where: and(eq(account.userId, userId), eq(account.providerId, 'google'))
	});
	return row ?? null;
}

export async function hasCalendarConnection(db: Database, userId: string): Promise<boolean> {
	const row = await findGoogleAccount(db, userId);
	return Boolean(row?.scope?.includes('calendar.freebusy'));
}

/**
 * Google Calendar FreeBusy API から busy 時間帯を取得する。
 * 失敗時(トークン失効・権限取り消し・API エラー)は null を返し、
 * 呼び出し側は「連携なし」として扱う(ページを壊さない)。
 * busy はレスポンスとしてのみ扱い、サーバーに保存しない。
 */
export async function fetchBusyWindows(
	auth: Auth,
	db: Database,
	userId: string,
	timeMinIso: string,
	timeMaxIso: string
): Promise<BusyWindow[] | null> {
	try {
		const googleAccount = await findGoogleAccount(db, userId);
		if (!googleAccount) return null;
		// accountId は Google 側の ID ではなく account 表の id
		const { accessToken } = await auth.api.getAccessToken({
			body: { accountId: googleAccount.id, userId }
		});
		if (!accessToken) {
			console.error('[calendar] getAccessToken returned empty accessToken');
			return null;
		}

		const res = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${accessToken}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				timeMin: timeMinIso,
				timeMax: timeMaxIso,
				items: [{ id: 'primary' }]
			})
		});
		if (!res.ok) {
			// 予定の中身は含まれない(エラーレスポンスのみ)。原因調査用に要点だけ出す
			const body = (await res.text()).slice(0, 500);
			console.error(`[calendar] freeBusy failed: HTTP ${res.status} ${body}`);
			return null;
		}

		const data = (await res.json()) as {
			calendars?: { primary?: { busy?: { start: string; end: string }[] } };
		};
		const busy = data.calendars?.primary?.busy ?? [];
		return busy.map((w) => ({ startMs: Date.parse(w.start), endMs: Date.parse(w.end) }));
	} catch (e) {
		console.error('[calendar] fetchBusyWindows threw:', e instanceof Error ? e.message : String(e));
		return null;
	}
}
