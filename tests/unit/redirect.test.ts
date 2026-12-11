import { describe, expect, it } from 'vitest';
import { safeRedirectTo } from '../../src/lib/server/redirect';

describe('safeRedirectTo', () => {
	it('サイト内のパスはそのまま', () => {
		expect(safeRedirectTo('/e/abc')).toBe('/e/abc');
		expect(safeRedirectTo('/e/abc?x=1#y')).toBe('/e/abc?x=1#y');
	});
	it('空・外部は / に', () => {
		for (const v of [null, '', 'https://evil.example', 'evil.example', '//evil.example', '/\\evil.example', '/\\/evil.example', '/\t/evil.example', '/ /evil', '/e/a\\b', '/..//evil.example', '/.//evil.example', '/e/..//evil.example', '/%2e%2e//evil.example']) {
			expect(safeRedirectTo(v), String(v)).toBe('/');
		}
	});
	it('制御文字を含むものは / に', () => {
		expect(safeRedirectTo('/e/\u0000x')).toBe('/');
		expect(safeRedirectTo('/e/\nx')).toBe('/');
	});
});
