// Better Auth CLI (schema generate) 専用の設定。実行時には使われない。
// 実行時の設定は src/lib/server/auth.ts の createAuth を参照。
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { jwt } from 'better-auth/plugins';
import { mcp } from '@better-auth/mcp';

export const auth = betterAuth({
	baseURL: 'http://localhost:5173',
	database: drizzleAdapter({} as never, { provider: 'sqlite' }),
	socialProviders: {
		google: {
			clientId: 'placeholder',
			clientSecret: 'placeholder'
		}
	},
	plugins: [
		jwt({ disableSettingJwtHeader: true }),
		mcp({
			loginPage: '/login',
			consentPage: '/oauth/consent',
			resource: 'http://localhost:5173/mcp',
			scopes: ['offline_access', 'events:read', 'answers:write'],
			resourceSeedScope: 'process',
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
			clientRegistrationDefaultApplicationType: 'infer'
		})
	]
});
