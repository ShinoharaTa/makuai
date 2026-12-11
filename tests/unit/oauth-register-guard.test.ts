import { describe, expect, it } from 'vitest';
import {
	hashIp,
	normalizeIp,
	sanitizeRegistration
} from '../../src/lib/server/oauth-register-guard';

function reg(overrides: Record<string, unknown> = {}) {
	return { redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], ...overrides };
}

function errorOf(raw: unknown) {
	const r = sanitizeRegistration(raw);
	return r.ok ? 'ok' : r.error;
}

describe('sanitizeRegistration: redirect_uris', () => {
	it.each([
		'https://claude.ai/api/mcp/auth_callback',
		'http://127.0.0.1:3118/callback',
		'http://localhost/callback',
		'http://[::1]:8080/callback'
	])('%s は通る', (uri) => {
		expect(errorOf(reg({ redirect_uris: [uri] }))).toBe('ok');
	});

	it.each([
		'http://example.com/cb',
		'myapp://cb',
		'https://localhost/cb',
		'https://user:pw@example.com/cb',
		'https://example.com/cb#frag',
		'not a url'
	])('%s は invalid_redirect_uri', (uri) => {
		expect(errorOf(reg({ redirect_uris: [uri] }))).toBe('invalid_redirect_uri');
	});

	it('無い・空・配列でないは拒否', () => {
		expect(errorOf({})).toBe('invalid_redirect_uri');
		expect(errorOf(reg({ redirect_uris: [] }))).toBe('invalid_redirect_uri');
		expect(errorOf(reg({ redirect_uris: 'https://claude.ai/cb' }))).toBe('invalid_redirect_uri');
	});

	it('5 件は通り、6 件は拒否', () => {
		const uris = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/cb${i}`);
		expect(errorOf(reg({ redirect_uris: uris(5) }))).toBe('ok');
		expect(errorOf(reg({ redirect_uris: uris(6) }))).toBe('invalid_redirect_uri');
	});

	it('255 文字は通り、256 文字は拒否', () => {
		const prefix = 'https://example.com/';
		const uri = (len: number) => prefix + 'a'.repeat(len - prefix.length);
		expect(errorOf(reg({ redirect_uris: [uri(255)] }))).toBe('ok');
		expect(errorOf(reg({ redirect_uris: [uri(256)] }))).toBe('invalid_redirect_uri');
	});
});

describe('sanitizeRegistration: client_name', () => {
	it('60 文字は通り、61 文字は拒否', () => {
		expect(errorOf(reg({ client_name: 'あ'.repeat(60) }))).toBe('ok');
		expect(errorOf(reg({ client_name: 'あ'.repeat(61) }))).toBe('invalid_client_metadata');
	});

	it('改行・制御文字・ゼロ幅・双方向制御文字は除かれ、前後の空白は切られる', () => {
		const r = sanitizeRegistration(
			reg({ client_name: '  Cla\nude‮​⁦ App\u0007  ' })
		);
		expect(r.ok && r.body.client_name).toBe('Claude App');
	});

	it('空になったら項目ごと落とす', () => {
		const r = sanitizeRegistration(reg({ client_name: ' ​\n ' }));
		expect(r.ok).toBe(true);
		expect(r.ok && 'client_name' in r.body).toBe(false);
	});

	it('文字列でなければ拒否', () => {
		expect(errorOf(reg({ client_name: 1 }))).toBe('invalid_client_metadata');
	});
});

describe('sanitizeRegistration: その他の項目', () => {
	it('許可していない項目は出力に無い', () => {
		const r = sanitizeRegistration(
			reg({
				client_name: 'x',
				logo_uri: 'https://example.com/logo.png',
				jwks_uri: 'https://example.com/jwks',
				scope: 'openid email',
				backchannel_logout_uri: 'https://example.com/logout',
				skip_consent: true,
				something_unknown: 1
			})
		);
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		for (const key of [
			'logo_uri',
			'jwks_uri',
			'scope',
			'backchannel_logout_uri',
			'skip_consent',
			'something_unknown'
		]) {
			expect(r.body).not.toHaveProperty(key);
		}
		expect(Object.keys(r.body).sort()).toEqual(['client_name', 'redirect_uris']);
	});

	it('token_endpoint_auth_method: 許可した 3 つは通り、private_key_jwt は拒否', () => {
		for (const m of ['none', 'client_secret_basic', 'client_secret_post']) {
			expect(errorOf(reg({ token_endpoint_auth_method: m }))).toBe('ok');
		}
		expect(errorOf(reg({ token_endpoint_auth_method: 'private_key_jwt' }))).toBe(
			'invalid_client_metadata'
		);
	});

	it('grant_types は authorization_code / refresh_token だけ残し、authorization_code が無ければ拒否', () => {
		const r = sanitizeRegistration(
			reg({ grant_types: ['authorization_code', 'client_credentials', 'refresh_token'] })
		);
		expect(r.ok && r.body.grant_types).toEqual(['authorization_code', 'refresh_token']);
		expect(errorOf(reg({ grant_types: ['client_credentials'] }))).toBe('invalid_client_metadata');
	});

	it('response_types は ["code"] のときだけ、application_type は web / native だけ渡す', () => {
		const ok = sanitizeRegistration(reg({ response_types: ['code'], application_type: 'native' }));
		expect(ok.ok && ok.body.response_types).toEqual(['code']);
		expect(ok.ok && ok.body.application_type).toBe('native');
		const dropped = sanitizeRegistration(
			reg({ response_types: ['code', 'token'], application_type: 'browser' })
		);
		expect(dropped.ok && 'response_types' in dropped.body).toBe(false);
		expect(dropped.ok && 'application_type' in dropped.body).toBe(false);
	});

	it('オブジェクトでなければ拒否', () => {
		expect(errorOf(null)).toBe('invalid_client_metadata');
		expect(errorOf([reg()])).toBe('invalid_client_metadata');
	});
});

describe('hashIp', () => {
	it('16 進 32 文字で、IP の平文を含まない', async () => {
		const h = await hashIp('secret', '127.0.0.1');
		expect(h).toMatch(/^[0-9a-f]{32}$/);
		expect(h).not.toContain('127.0.0.1');
		expect(await hashIp('secret', '127.0.0.1')).toBe(h);
		expect(await hashIp('other', '127.0.0.1')).not.toBe(h);
	});

	it('IPv6 は先頭 64 ビットで同じ値になる', async () => {
		expect(normalizeIp('2001:db8:1:2::1')).toBe(normalizeIp('2001:0db8:0001:0002:ffff::9'));
		expect(await hashIp('s', '2001:db8:1:2::1')).toBe(await hashIp('s', '2001:db8:1:2:aa:bb:cc:dd'));
		expect(await hashIp('s', '2001:db8:1:2::1')).not.toBe(await hashIp('s', '2001:db8:1:3::1'));
		expect(normalizeIp('::ffff:10.0.0.1')).toBe('10.0.0.1');
	});

	it('IP が無い・不正なら例外にせず固定のバケットで数える(cf-connecting-ip なし)', async () => {
		for (const ip of [null, undefined, '', '  ', 'not-an-ip', '1.2.3', 'zz::1::2']) {
			expect(normalizeIp(ip)).toBe('unknown');
		}
		expect(await hashIp('s', null)).toBe(await hashIp('s', 'garbage'));
		expect(await hashIp('s', null)).toMatch(/^[0-9a-f]{32}$/);
	});
});
