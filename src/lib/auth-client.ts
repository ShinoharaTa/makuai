import { createAuthClient } from 'better-auth/svelte';
import { oauthProviderClient } from '@better-auth/oauth-provider/client';

// oauthProviderClient: 認可の途中(/login・/oauth/consent のクエリに署名つきの認可要求がある)で
// 送る要求に oauth_query を自動で付ける。ログイン後の認可の続きと、同意の送信に使う
export const authClient = createAuthClient({
	plugins: [oauthProviderClient()]
});
