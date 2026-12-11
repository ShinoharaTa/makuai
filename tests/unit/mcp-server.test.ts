import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOOL_FAILED_MESSAGE, guardTool } from '../../src/lib/server/mcp/server';

describe('guardTool', () => {
	afterEach(() => vi.restoreAllMocks());

	it('例外の文言(SQL・パラメータ)を結果にもログにも出さない', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const tool = guardTool('get_event', async () => {
			throw new Error('Failed query: select * from "participants" where "user_id" = ? params: u_secret');
		});
		const r = await tool({});
		expect(r).toEqual({ isError: true, content: [{ type: 'text', text: TOOL_FAILED_MESSAGE }] });
		const out = JSON.stringify(r) + JSON.stringify(log.mock.calls);
		expect(out).not.toContain('u_secret');
		expect(out).not.toContain('select');
		expect(log).toHaveBeenCalledWith('[mcp] tool', 'get_event', 'Error');
	});

	it('成功した結果はそのまま返す', async () => {
		const tool = guardTool('list_my_events', async (a: { x: number }) => ({ ok: a.x }));
		expect(await tool({ x: 1 })).toEqual({ ok: 1 });
	});
});
