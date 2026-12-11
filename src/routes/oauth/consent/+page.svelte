<script lang="ts">
	import { authClient } from '$lib/auth-client';

	let { data } = $props();

	const SCOPE_LABELS: Record<string, string> = {
		'events:read': '参加中・主催中の調整と、参加者の表示名・○△× を読む'
	};

	let sending = $state<'accept' | 'deny' | null>(null);
	let errorMessage = $state('');

	// 送信には oauthProviderClient がこのページのクエリ(署名つき)を oauth_query として付ける。
	// 戻り先への移動も Better Auth のクライアントが行う
	async function decide(accept: boolean) {
		sending = accept ? 'accept' : 'deny';
		errorMessage = '';
		const { error } = await authClient.oauth2.consent({ accept });
		if (error) {
			errorMessage =
				'送信できませんでした。時間がたって要求の期限が切れた可能性があります。接続を始めたアプリでもう一度やり直してください。';
			sending = null;
		}
	}
</script>

<svelte:head>
	<title>アプリとの連携 — 幕間 makuai</title>
</svelte:head>

<section class="consent">
	{#if data.request}
		{@const req = data.request}
		<div class="card consent-card">
			<p class="label muted">連携を求めているアプリの戻り先</p>
			{#if req.redirect.loopback}
				<p class="host">この端末で<wbr />動いているアプリ<span class="host-sub">({req.redirect.host})</span></p>
			{:else}
				<p class="host">{req.redirect.host}</p>
			{/if}
			<p class="client-name muted">
				{#if req.clientName}
					<span class="name" title={req.clientName}>"{req.clientName}"</span>
					<span class="nowrap">と名乗るアプリ</span>
				{:else}
					名前のないアプリ
				{/if}
			</p>

			<div class="caution">
				<p>このアプリは makuai が確認したものではありません。名前はアプリが自分で付けたものです。</p>
				<p>いま自分で接続の操作をしていて、戻り先に心当たりがあるときだけ許可してください。</p>
				{#if req.redirect.loopback}
					<p>戻り先がこの端末の中なので、同じ端末の別のプログラムが受け取る可能性があります。</p>
				{/if}
			</div>

			{#if data.scopes.length > 0}
				<div class="scopes">
					<p class="label muted">許可すると、このアプリができること</p>
					<ul>
						{#each data.scopes as scope (scope)}
							<li>{SCOPE_LABELS[scope] ?? scope}</li>
						{/each}
					</ul>
					<p class="muted small">調整の ID・タイトル・参加者の表示名が、接続先の AI 事業者に渡ります。</p>
				</div>
			{/if}

			{#if errorMessage}
				<p class="error-note" role="alert">{errorMessage}</p>
			{/if}

			<div class="actions">
				<button class="btn btn-ghost" onclick={() => decide(false)} disabled={sending !== null}>
					{sending === 'deny' ? '送信中…' : '許可しない'}
				</button>
				<button class="btn btn-primary" onclick={() => decide(true)} disabled={sending !== null}>
					{sending === 'accept' ? '送信中…' : '許可する'}
				</button>
			</div>
			<p class="muted small">許可したあとも、<a href="/settings">設定</a>の「連携中のアプリ」から解除できます。</p>
		</div>
	{:else}
		<div class="card consent-card">
			<h1 class="problem-title">この連携の要求は確認できませんでした</h1>
			<p class="muted">
				アプリが見つからないか、戻り先が登録されたものと違います。接続を始めたアプリで、もう一度やり直してください。
			</p>
			<a class="btn btn-ghost" href="/">トップへ</a>
		</div>
	{/if}
</section>

<style>
	.consent {
		display: flex;
		justify-content: center;
		padding: 2rem 0;
	}

	.consent-card {
		width: 100%;
		max-width: 460px;
		display: grid;
		gap: 0.8rem;
		padding: 1.8rem 1.6rem;
	}

	.consent-card p {
		margin: 0;
	}

	.label {
		font-size: 0.85em;
	}

	/* 一番目立たせるのは戻り先(名前は自己申告なので補助) */
	.host {
		font-size: 1.6rem;
		font-weight: 700;
		line-height: 1.3;
		/* 「この端末で動いているアプリ」は <wbr> の位置でだけ折る */
		word-break: keep-all;
		overflow-wrap: anywhere;
	}

	.host-sub {
		font-size: 0.6em;
		font-weight: 400;
		color: var(--text-dim);
		margin-left: 0.3em;
	}

	/* 名前は 1 行。はみ出しは省略し、「と名乗るアプリ」は残す */
	.client-name {
		display: flex;
		align-items: baseline;
		gap: 0.3em;
		min-width: 0;
		white-space: nowrap;
	}


	.name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.nowrap {
		white-space: nowrap;
	}

	.caution {
		display: grid;
		gap: 0.4rem;
		background: color-mix(in srgb, var(--gold) 10%, transparent);
		border: 1px solid color-mix(in srgb, var(--gold) 45%, transparent);
		border-radius: 8px;
		padding: 0.7em 1em;
		font-size: 0.9em;
	}

	.scopes {
		display: grid;
		gap: 0.4rem;
	}

	.scopes ul {
		margin: 0;
		padding-left: 1.2em;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.6rem;
		flex-wrap: wrap;
		margin-top: 0.4rem;
	}

	.small {
		font-size: 0.85em;
	}

	.problem-title {
		font-size: 1.2rem;
		margin: 0;
	}

	.consent-card > .btn {
		justify-self: start;
	}
</style>
