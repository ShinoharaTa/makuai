import { describe, expect, it } from 'vitest';
import { answerOutput, cleanText, eventOutput } from '../../src/lib/server/mcp/output';
import type { EventRow } from '../../src/lib/server/guards';

describe('cleanText', () => {
	it('改行・行区切りは空白 1 つにする', () => {
		expect(cleanText('a\r\nb\u2028c\n\nd', 100)).toBe('a b c d');
	});

	it('制御文字・ゼロ幅・双方向制御を除く', () => {
		expect(cleanText('\u202eab\u200bc\u0007\u2066d\ufeff', 100)).toBe('abcd');
	});

	it('ZWJ は残す(合成絵文字を壊さない)', () => {
		const family = '👨\u200d👩\u200d👧';
		expect(cleanText(family, 100)).toBe(family);
	});

	it('長さで切って末尾に … を付ける(コードポイントで数える)', () => {
		expect(cleanText('あいうえお', 5)).toBe('あいうえお');
		expect(cleanText('あいうえおか', 5)).toBe('あいうえ…');
		expect(cleanText('😀😀😀', 2)).toBe('😀…');
	});

	it('前後の空白を落とす', () => {
		expect(cleanText('  x  ', 10)).toBe('x');
	});
});

describe('eventOutput', () => {
	const event: EventRow = {
		id: 'ev1',
		ownerId: 'u_owner',
		groupId: null,
		title: 't',
		venue: '  ',
		memo: null,
		status: 'open',
		confirmedSlotId: null,
		createdAt: new Date(0),
		updatedAt: new Date(0)
	};
	const detail = {
		slots: [
			{
				id: 's1',
				eventId: 'ev1',
				date: '2027-01-01',
				startTime: '13:00',
				label: '',
				isCancelled: false,
				createdAt: new Date(0)
			}
		],
		participants: [
			{ id: 'p1', userId: 'u_me', name: 'わたし', hasCustomName: false, image: 'https://lh3.googleusercontent.com/x' },
			{ id: 'p2', userId: 'u_other', name: 'ほか', hasCustomName: true, image: null }
		],
		marks: { p1: { s1: 'yes' as const }, p2: { s1: 'no' as const } },
		counts: { s1: { yes: 1, maybe: 0, no: 1 } }
	};

	it('内部の user id・participant id・アイコン URL を出さない', () => {
		const text = JSON.stringify(eventOutput(event, 'participant', detail, 'u_me'));
		expect(text).not.toContain('u_');
		expect(text).not.toContain('p1');
		expect(text).not.toContain('googleusercontent');
	});

	it('自分の回答・空の会場は null・timezone', () => {
		const out = eventOutput(event, 'participant', detail, 'u_me');
		expect(out.my_answers).toEqual({ s1: 'yes' });
		expect(out.venue).toBeNull();
		expect(out.timezone).toBe('Asia/Tokyo');
		expect(out.participants).toEqual([
			{ name: 'わたし', answers: { s1: 'yes' } },
			{ name: 'ほか', answers: { s1: 'no' } }
		]);
	});

	it('回答していなければ my_answers は null', () => {
		expect(eventOutput(event, 'owner', detail, 'u_owner').my_answers).toBeNull();
	});
});

describe('answerOutput', () => {
	it('保存・未回答に戻した・中止で無視した slot_id だけを返す(unknownSlotIds は出さない)', () => {
		expect(
			answerOutput('ev1', {
				savedSlotIds: ['s1'],
				clearedSlotIds: ['s2'],
				ignoredSlotIds: ['s3'],
				unknownSlotIds: ['x']
			})
		).toEqual({ event_id: 'ev1', saved_slot_ids: ['s1'], cleared_slot_ids: ['s2'], ignored_slot_ids: ['s3'] });
	});
});
