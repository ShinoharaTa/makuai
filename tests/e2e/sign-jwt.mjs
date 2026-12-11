// e2e 用: jwks 表の署名鍵で任意の JWT(別の aud・期限切れなど)を作る。
// 使い方: node sign-jwt.mjs <BETTER_AUTH_SECRET> <jwks.id> <jwks.private_key> <payload JSON>
import { webcrypto } from 'node:crypto';
import { symmetricDecrypt } from 'better-auth/crypto';

const [, , secret, kid, encrypted, payload] = process.argv;
const jwk = JSON.parse(await symmetricDecrypt({ key: secret, data: JSON.parse(encrypted) }));
const key = await webcrypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['sign']);
const b64 = (s) => Buffer.from(s).toString('base64url');
const input = `${b64(JSON.stringify({ alg: 'EdDSA', kid, typ: 'at+jwt' }))}.${b64(payload)}`;
const sig = await webcrypto.subtle.sign('Ed25519', key, new TextEncoder().encode(input));
console.log(`${input}.${Buffer.from(sig).toString('base64url')}`);
