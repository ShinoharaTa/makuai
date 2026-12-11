import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { jwt } from 'better-auth/plugins';
import { mcp } from '@better-auth/mcp';
import type { Database } from './db';
import * as schema from './db/schema';

export interface AuthEnv {
	BETTER_AUTH_URL: string;
	BETTER_AUTH_SECRET: string;
	GOOGLE_CLIENT_ID: string;
	GOOGLE_CLIENT_SECRET: string;
}

// MCP クライアント(/mcp)向け OAuth のスコープ。answers:write は同意画面で外せる(外すと読み取りだけの接続)。
// 足したときは、登録済みクライアントの scopes(登録時の写し)もマイグレーションで更新する(0006)
export const MCP_SCOPES = ['offline_access', 'events:read', 'answers:write'];

// コネクタに入れる URL と完全一致させる(トークンの aud になる)
export function mcpResource(env: Pick<AuthEnv, 'BETTER_AUTH_URL'>) {
	return `${env.BETTER_AUTH_URL}/mcp`;
}

// D1 はリクエストごとに platform.env から取る必要があるため、
// シングルトンにせず hooks.server.ts でリクエストごとに生成する。
export function createAuth(db: Database, env: AuthEnv) {
	return betterAuth({
		baseURL: env.BETTER_AUTH_URL,
		secret: env.BETTER_AUTH_SECRET,
		database: drizzleAdapter(db, { provider: 'sqlite', schema }),
		disabledPaths: [
			// mcp() は jwt の /token と set-auth-jwt ヘッダを使わない
			'/token',
			// クライアントの登録・変更は /oauth2/register(hooks.server.ts で検査済み)だけにする。
			// 以下はログイン済みの Cookie で叩けて、登録の守りを通らないので閉じる
			'/oauth2/create-client',
			'/oauth2/update-client',
			'/oauth2/delete-client',
			'/oauth2/client/rotate-secret',
			'/oauth2/client/rotate-keys'
		],
		socialProviders: {
			google: {
				clientId: env.GOOGLE_CLIENT_ID,
				clientSecret: env.GOOGLE_CLIENT_SECRET,
				// カレンダー連携(任意)で refresh_token を得るため offline を要求。
				// 基本ログインのスコープは変えず、freebusy スコープは linkSocial で追加同意を取る
				accessType: 'offline'
			}
		},
		plugins: [
			jwt({ disableSettingJwtHeader: true }),
			mcp({
				loginPage: '/login',
				consentPage: '/oauth/consent',
				resource: mcpResource(env),
				// openid / profile / email は入れない(ID トークンもメールも出さない)
				scopes: MCP_SCOPES,
				// リクエストごとに createAuth するので、oauth_resource の読み込みは isolate で 1 回にする
				resourceSeedScope: 'process',
				// 未認証の動的クライアント登録(DCR)。登録口の検査・上限は hooks.server.ts で先に行う
				allowDynamicClientRegistration: true,
				allowUnauthenticatedClientRegistration: true,
				// application_type を省いた登録で、ループバックの戻り先なら native と見なす
				clientRegistrationDefaultApplicationType: 'infer'
			})
		]
	});
}

export type Auth = ReturnType<typeof createAuth>;
export type SessionUser = Auth['$Infer']['Session']['user'];
export type Session = Auth['$Infer']['Session']['session'];
