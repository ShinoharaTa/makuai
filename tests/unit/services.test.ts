import { isActionFailure, isHttpError } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { actionFailure } from '../../src/lib/server/action-failure';
import { isOwner, type EventRow } from '../../src/lib/server/guards';
import type { ServiceErrorCode } from '../../src/lib/server/services/errors';
import { redirectsView } from '../../src/lib/server/services/connections';
import { parseSlotRows } from '../../src/lib/server/services/events';
import { validateSlotInput } from '../../src/lib/server/services/slots';

function event(overrides: Partial<EventRow> = {}): EventRow {
	return {
		id: 'ev1',
		ownerId: 'owner1',
		groupId: null,
		title: 't',
		venue: null,
		memo: null,
		status: 'open',
		confirmedSlotId: null,
		createdAt: new Date(0),
		updatedAt: new Date(0),
		...overrides
	};
}

describe('validateSlotInput', () => {
	it('正常な入力は trim して返す', () => {
		expect(validateSlotInput({ date: ' 2026-08-01 ', startTime: '13:00 ', label: ' 昼 ' })).toEqual({
			date: '2026-08-01',
			startTime: '13:00',
			label: '昼'
		});
	});

	it('日付不正', () => {
		expect(validateSlotInput({ date: '2026/08/01', startTime: '13:00', label: '' })).toBe(
			'日付が正しくありません'
		);
	});

	it('時刻不正', () => {
		expect(validateSlotInput({ date: '2026-08-01', startTime: '1300', label: '' })).toBe(
			'開始時間が正しくありません'
		);
	});

	it('ラベル 31 字は長すぎる', () => {
		expect(validateSlotInput({ date: '2026-08-01', startTime: '13:00', label: 'あ'.repeat(31) })).toBe(
			'ラベルが長すぎます'
		);
	});
});

describe('parseSlotRows', () => {
	const row = (date: string, startTime: string, label = '') => ({ date, startTime, label });

	it('空行を読み飛ばす', () => {
		expect(parseSlotRows([row('', ''), row('2026-08-01', '13:00', '昼'), row(' ', ' ')])).toEqual([
			{ date: '2026-08-01', startTime: '13:00', label: '昼' }
		]);
	});

	it('2 行目の日付不正は「候補 2 の…」', () => {
		expect(parseSlotRows([row('2026-08-01', '13:00'), row('2026-8-1', '13:00')])).toBe(
			'候補 2 の日付が正しくありません'
		);
	});

	it('0 件', () => {
		expect(parseSlotRows([row('', '')])).toBe('候補の日時(日付と開始時間)を1つ以上入れてください');
	});

	it('重複', () => {
		expect(parseSlotRows([row('2026-08-01', '13:00', '昼'), row('2026-08-01', '13:00', '昼')])).toBe(
			'同じ候補が重複しています: 2026-08-01 13:00 昼'
		);
	});
});

describe('isOwner', () => {
	it('本人は true', () => {
		expect(isOwner(event(), 'owner1')).toBe(true);
	});

	it('他人は false', () => {
		expect(isOwner(event(), 'someone')).toBe(false);
	});
});

describe('actionFailure', () => {
	it.each([
		['event_not_found', 404],
		['not_owner', 403]
	] as const)('%s は %i を throw', (code, status) => {
		try {
			actionFailure({ code, message: 'm' });
			expect.unreachable();
		} catch (e) {
			expect(isHttpError(e, status)).toBe(true);
		}
	});

	it.each([
		['group_forbidden', 403],
		['conflict', 409],
		['invalid', 400],
		['internal', 500]
	] as [ServiceErrorCode, number][])('%s は fail(%i)', (code, status) => {
		const r = actionFailure({ code, message: 'm' });
		expect(isActionFailure(r)).toBe(true);
		expect(r).toMatchObject({ status, data: { message: 'm' } });
	});
});

describe('redirectsView(連携中のアプリの戻り先)', () => {
	it('ホスト名で重複を除き、登録順に並べる', () => {
		expect(
			redirectsView(['https://a.example/cb', 'https://a.example/other', 'http://127.0.0.1/cb'])
		).toEqual({
			hosts: [
				{ host: 'a.example', loopback: false },
				{ host: '127.0.0.1', loopback: true }
			],
			more: 0
		});
	});

	it('3 件を超えたら先頭 3 件と残りの件数', () => {
		const v = redirectsView([1, 2, 3, 4, 5].map((n) => `https://h${n}.example/cb`));
		expect(v.hosts.map((h) => h.host)).toEqual(['h1.example', 'h2.example', 'h3.example']);
		expect(v.more).toBe(2);
	});

	it('読めない戻り先は数えない', () => {
		expect(redirectsView(['not a url', 'ftp://x.example/'])).toEqual({ hosts: [], more: 0 });
	});
});
