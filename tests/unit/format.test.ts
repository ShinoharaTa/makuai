import { describe, expect, it } from 'vitest';
import { formatSlot, splitHost } from '../../src/lib/format';

describe('formatSlot', () => {
	it('曜日付きで日付と時刻を整形する', () => {
		expect(formatSlot({ date: '2026-08-01', startTime: '13:00', label: '' })).toBe(
			'8/1(土) 13:00'
		);
	});

	it('ラベルがあれば末尾に付く', () => {
		expect(formatSlot({ date: '2026-08-01', startTime: '18:00', label: '夜の部' })).toBe(
			'8/1(土) 18:00 夜の部'
		);
	});

	it('年またぎでも曜日が正しい', () => {
		expect(formatSlot({ date: '2027-01-01', startTime: '00:30', label: '' })).toBe(
			'1/1(金) 00:30'
		);
	});
});

describe('splitHost', () => {
	it('末尾 2 ラベルを domain に、その前を prefix に分ける', () => {
		expect(splitHost('claude.ai.auth-callback.example.evil.example')).toEqual({
			prefix: 'claude.ai.auth-callback.example.',
			domain: 'evil.example'
		});
		expect(splitHost('www.example.co.jp')).toEqual({ prefix: 'www.', domain: 'example.co.jp' });
		expect(splitHost('claude.ai.evil.workers.dev')).toEqual({ prefix: 'claude.ai.', domain: 'evil.workers.dev' });
		expect(splitHost('evil.co.jp')).toEqual({ prefix: '', domain: 'evil.co.jp' });
	});

	it('末尾のドットは外して分ける', () => {
		expect(splitHost('claude.ai.evil.example.')).toEqual({ prefix: 'claude.ai.', domain: 'evil.example' });
	});

	it('2 ラベル以下・IP はそのまま domain', () => {
		expect(splitHost('claude.ai')).toEqual({ prefix: '', domain: 'claude.ai' });
		expect(splitHost('localhost')).toEqual({ prefix: '', domain: 'localhost' });
		expect(splitHost('127.0.0.1')).toEqual({ prefix: '', domain: '127.0.0.1' });
		expect(splitHost('[::1]')).toEqual({ prefix: '', domain: '[::1]' });
	});
});
