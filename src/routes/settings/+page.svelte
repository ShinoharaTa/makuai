<script lang="ts">
	import type { SubmitFunction } from '@sveltejs/kit';
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import { authClient } from '$lib/auth-client';
	import SectionTitle from '$lib/components/SectionTitle.svelte';
	import { withConfirm } from '$lib/confirm';
	import { toast } from '$lib/toast.svelte';

	let { data, form } = $props();

	const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
	let connecting = $state(false);
	// 編集フォームを開いているルール(一覧は文章 1 行で出し、編集はタップで開く)
	let editingId = $state<string | null>(null);
	// 編集の保存に失敗したときのメッセージ。ページ上部ではなく編集中のカード内に出す
	let editError = $state<string | null>(null);
	let editForm = $state<HTMLFormElement>();

	// 編集フォームの値が、保存済みのルールから変わっているか
	function editIsDirty(): boolean {
		const rule = data.rules.find((r) => r.id === editingId);
		if (!rule || !editForm) return false;
		const fd = new FormData(editForm);
		const days = fd.getAll('day').map(String).sort().join(',');
		const saved = rule.days.split(',').sort().join(',');
		return (
			days !== saved ||
			fd.get('start_time') !== rule.startTime ||
			fd.get('end_time') !== rule.endTime
		);
	}

	async function openEdit(id: string) {
		if (editingId && editingId !== id && editIsDirty()) {
			if (!confirm('編集中のルールに保存していない変更があります。破棄して別のルールを編集しますか?')) return;
		}
		editError = null;
		editingId = id;
		await tick();
		editForm?.querySelector<HTMLInputElement>('input:not([type="hidden"])')?.focus();
	}

	async function closeEdit(focusId: string | null) {
		editError = null;
		editingId = null;
		if (!focusId) return;
		await tick();
		document.querySelector<HTMLButtonElement>(`[data-edit-rule="${focusId}"]`)?.focus();
	}

	// '1,2,3,4,5' → '月〜金'。3 日以上の連続は「〜」でつなぎ、それ以外は「・」で並べる
	function formatDays(csv: string): string {
		const days = [...new Set(csv.split(',').map(Number))].sort((a, b) => a - b);
		if (days.length === 7) return '毎日';
		const parts: string[] = [];
		for (let i = 0; i < days.length; ) {
			let j = i;
			while (j + 1 < days.length && days[j + 1] === days[j] + 1) j++;
			if (j - i >= 2) parts.push(`${dayNames[days[i]]}〜${dayNames[days[j]]}`);
			else for (let k = i; k <= j; k++) parts.push(dayNames[days[k]]);
			i = j + 1;
		}
		return parts.join('・');
	}

	// 追加フォームだけ送信後に空へ戻す。編集フォームはリセットすると値が消える(#40)
	const toastResult: SubmitFunction =
		({ action }) =>
		async ({ result, update }) => {
			const isUpdate = action.search === '?/update';
			editError = null;
			await update({ reset: action.search === '?/add' });
			if (result.type === 'success') {
				if (isUpdate) await closeEdit(editingId);
				toast('反映しました');
			} else if (isUpdate && result.type === 'failure') {
				editError = String(result.data?.message ?? '保存できませんでした');
			}
		};

	// 連携中のアプリの日時。サーバーとブラウザで同じ表示にするため日本時間に固定する
	const dateTime = new Intl.DateTimeFormat('ja-JP', {
		timeZone: 'Asia/Tokyo',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit'
	});

	// 書き込みの記録(mcp_audit)の見せ方
	const TOOL_LABELS: Record<string, string> = { answer_event: '回答の登録' };
	const OUTCOME_LABELS: Record<string, string> = {
		ok: '保存した',
		denied_scope: '拒否(書き込みの許可なし)',
		conflict: '拒否(募集停止中)',
		invalid: '拒否(内容の誤り)'
	};

	async function signOut() {
		await authClient.signOut();
		await invalidateAll();
		await goto('/');
	}

	async function connectCalendar() {
		connecting = true;
		await authClient.linkSocial({
			provider: 'google',
			scopes: [data.calendarScope],
			callbackURL: '/settings'
		});
	}
</script>

<svelte:head>
	<title>設定 — 幕間 makuai</title>
</svelte:head>

<h1>設定</h1>
<p class="muted">
	都合ルールとカレンダー連携を設定しておくと、新しい調整を開いたときに ○× が自動で下書きされます(保存するまで回答にはなりません)。<br />
	内容はあなたにしか見えず、他のメンバーには ○× しか伝わりません。
</p>

{#if form?.message && !editError}
	<p class="error-note">{form.message}</p>
{/if}
<SectionTitle>登録済みのルール</SectionTitle>
{#if data.rules.length > 0}
	<ul class="rule-list">
		{#each data.rules as rule (rule.id)}
			<li class="card rule-card">
				{#if editingId === rule.id}
					<form
						method="POST"
						action="?/update"
						use:enhance={toastResult}
						class="rule-edit"
						bind:this={editForm}
					>
						<input type="hidden" name="rule_id" value={rule.id} />
						<div class="day-row" role="group" aria-label="曜日">
							{#each dayNames as name, i (i)}
								<label class="day-choice" class:weekend={i === 0 || i === 6}>
									<input
										type="checkbox"
										name="day"
										value={i}
										checked={rule.days.split(',').includes(String(i))}
									/>
									<span>{name}</span>
								</label>
							{/each}
						</div>
						<span class="time-pair">
							<input type="time" name="start_time" value={rule.startTime} required aria-label="開始" />
							<span>〜</span>
							<input type="time" name="end_time" value={rule.endTime} required aria-label="終了" />
							<span class="muted nowrap">は行けない</span>
						</span>
						{#if editError}
							<p class="error-note edit-error" role="alert">{editError}</p>
						{/if}
						<div class="rule-actions">
							<button class="btn btn-sm">保存</button>
							<button type="button" class="btn btn-ghost btn-sm" onclick={() => closeEdit(rule.id)}>
								やめる
							</button>
						</div>
					</form>
				{:else}
					<p class="rule-summary">
						<span class="rule-prefix">🚫</span>
						<span>
							<span class="nowrap">{formatDays(rule.days)}</span>
							<span class="nowrap">{rule.startTime}〜{rule.endTime}</span>
							<span class="muted nowrap">は行けない</span>
						</span>
					</p>
					<div class="rule-actions">
						<button
							type="button"
							class="btn btn-sm"
							data-edit-rule={rule.id}
							onclick={() => openEdit(rule.id)}
						>
							編集
						</button>
						<form method="POST" action="?/remove" use:enhance={toastResult}>
							<input type="hidden" name="rule_id" value={rule.id} />
							<button class="btn btn-ghost btn-sm">削除</button>
						</form>
					</div>
				{/if}
			</li>
		{/each}
	</ul>
{:else}
	<p class="muted">まだありません。よくある例: 平日の 09:00〜18:00(仕事・学校)、毎日 23:00〜23:59(終電)。</p>
{/if}

<SectionTitle>Google カレンダー連携(任意)</SectionTitle>
<div class="card calendar-card">
	{#if data.calendarConnected}
		<p class="connected">✅ 連携済み。調整を開いたとき、予定が埋まっている候補は × で下書きされます。</p>
		<p class="muted small">
			読み取るのは「空いている / 埋まっている」の時間帯だけで、予定のタイトルや内容は一切取得しません。
			busy かどうかも他のメンバーには伝わりません(伝わるのは送信した ○× のみ)。<br />
			連携をやめるには
			<a href="https://myaccount.google.com/permissions" target="_blank" rel="noopener noreferrer">
				Google アカウントのアクセス権設定</a>から makuai の権限を削除してください。
		</p>
	{:else}
		<p class="muted">
			連携すると、調整を開いたときにカレンダーの空き状況も下書きに反映されます。<br />
			読み取るのは「空き / 埋まり」の時間帯のみで、<strong>予定のタイトルや内容は取得すらしません</strong>。
		</p>
		<button class="btn" onclick={connectCalendar} disabled={connecting}>
			{connecting ? 'Google へ移動中…' : 'Google カレンダーと連携する'}
		</button>
	{/if}
</div>

<SectionTitle>ルールを追加</SectionTitle>
<form method="POST" action="?/add" use:enhance={toastResult}>
	<div class="card add-card">
		<div class="day-row" role="group" aria-label="曜日">
			{#each dayNames as name, i (i)}
				<label class="day-choice" class:weekend={i === 0 || i === 6}>
					<input type="checkbox" name="day" value={i} />
					<span>{name}</span>
				</label>
			{/each}
		</div>
		<div class="time-row">
			<label>
				この時間から
				<input type="time" name="start_time" required />
			</label>
			<span class="tilde">〜</span>
			<label>
				この時間まで
				<input type="time" name="end_time" required />
			</label>
			<span class="muted">は行けない</span>
		</div>
		<button type="submit" class="btn btn-primary">追加する</button>
	</div>
</form>

<SectionTitle>連携中のアプリ</SectionTitle>
{#if data.connections.length > 0}
	<ul class="connection-list">
		{#each data.connections as c (c.consentId)}
			<li class="card connection-card">
				<div class="connection-main">
					<div class="connection-host">
						{#if c.redirects.hosts.length === 0}
							戻り先不明
						{:else if c.redirects.hosts.every((h) => h.loopback)}
							この端末で<wbr />動いているアプリ<span class="muted host-sub"
								>({c.redirects.hosts.map((h) => h.host).join('、')})</span
							>
						{:else}
							{c.redirects.hosts.map((h) => h.host).join('、')}
						{/if}
						{#if c.redirects.more > 0}
							<span class="muted host-sub nowrap">ほか {c.redirects.more} 件</span>
						{/if}
					</div>
					<div class="connection-name muted">
						{#if c.clientName}
							<span class="name" title={c.clientName}>"{c.clientName}"</span>
							<span class="nowrap">と名乗るアプリ</span>
						{:else}
							名前のないアプリ
						{/if}
					</div>
					<div class="connection-dates muted small">
						<span class="nowrap">許可した日 {dateTime.format(c.grantedAt)}</span>
						<span class="nowrap">
							最後に使った日 {c.lastUsedAt ? dateTime.format(c.lastUsedAt) : '未使用'}
						</span>
					</div>
				</div>
				<form
					method="POST"
					action="?/revokeConnection"
					use:enhance={withConfirm('このアプリとの連携を解除しますか?アプリからは makuai が読めなくなります。')}
				>
					<input type="hidden" name="consent_id" value={c.consentId} />
					<button class="btn btn-danger btn-sm">連携を解除</button>
				</form>
			</li>
		{/each}
	</ul>
{:else}
	<p class="muted">まだありません。Claude などの AI アシスタントから makuai につなぐと、ここに出ます。</p>
{/if}
<p class="muted small">ログアウトしても連携は切れません。やめるときは「連携を解除」を押してください。</p>
{#if data.recentWrites.length > 0}
	<h3 class="writes-title">アプリからの書き込み(直近 {data.recentWrites.length} 件)</h3>
	<ul class="card write-list">
		{#each data.recentWrites as w (w.id)}
			<li class="write-row">
				<div class="write-meta muted small">
					<span class="nowrap">{dateTime.format(w.createdAt)}</span>
					<span class="nowrap">{TOOL_LABELS[w.tool] ?? w.tool}</span>
					<span class="nowrap outcome" class:outcome-ok={w.outcome === 'ok'}
						>{OUTCOME_LABELS[w.outcome] ?? w.outcome}</span
					>
				</div>
				<div class="write-event">
					{#if w.event}
						<a href="/e/{w.event.id}">{w.event.title}</a>
					{:else}
						<span class="muted small">(調整を特定できない呼び出し、または削除された調整)</span>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
{/if}

<SectionTitle>アカウント</SectionTitle>
<div class="card account-card">
	<div class="account-row">
		{#if data.account.image}
			<img src={data.account.image} alt="" class="account-avatar" referrerpolicy="no-referrer" />
		{/if}
		<div>
			<div class="account-name">{data.account.name}</div>
			<div class="muted small">{data.account.email}</div>
		</div>
	</div>
	<button class="btn btn-ghost btn-sm" onclick={signOut}>ログアウト</button>
</div>

<style>
	.account-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin-top: 1rem;
		flex-wrap: wrap;
	}

	.account-row {
		display: flex;
		align-items: center;
		gap: 0.8rem;
	}

	.account-avatar {
		width: 40px;
		height: 40px;
		border-radius: 50%;
	}

	.account-name {
		font-weight: 700;
	}

	.connection-list {
		list-style: none;
		margin: 0.8rem 0 0;
		padding: 0;
		display: grid;
		gap: 0.6rem;
	}

	.connection-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.8rem;
		padding: 0.8rem 1.1rem;
		flex-wrap: wrap;
	}

	.connection-main {
		display: grid;
		gap: 0.15rem;
		flex: 1 1 14em;
		min-width: 0;
	}

	/* 戻り先を主に、名前(自己申告)は補助に */
	.connection-host {
		font-weight: 700;
		font-size: 1.05em;
		word-break: keep-all;
		overflow-wrap: anywhere;
	}

	.host-sub {
		font-weight: 400;
		font-size: 0.85em;
		margin-left: 0.3em;
	}

	.connection-name {
		display: flex;
		align-items: baseline;
		gap: 0.3em;
		min-width: 0;
		white-space: nowrap;
		font-size: 0.9em;
	}


	.name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.connection-dates {
		display: flex;
		flex-wrap: wrap;
		column-gap: 1em;
	}

	.writes-title {
		font-size: 0.95rem;
		margin: 1.2rem 0 0.5rem;
	}

	.write-list {
		list-style: none;
		margin: 0;
		padding: 0.3rem 1.1rem;
	}

	.write-row {
		display: grid;
		gap: 0.1rem;
		padding: 0.55rem 0;
		min-width: 0;
	}

	.write-row + .write-row {
		border-top: 1px solid var(--border);
	}

	.write-meta {
		display: flex;
		flex-wrap: wrap;
		column-gap: 0.8em;
	}

	.outcome {
		color: var(--gold);
	}

	.outcome-ok {
		color: var(--yes);
	}

	.write-event {
		overflow-wrap: anywhere;
	}

	.rule-list {
		list-style: none;
		margin: 0.8rem 0 0;
		padding: 0;
		display: grid;
		gap: 0.6rem;
	}

	.rule-card {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.8rem;
		padding: 0.7rem 1.1rem;
		flex-wrap: wrap;
	}

	.rule-edit {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		flex-wrap: wrap;
		flex: 1;
	}

	.rule-prefix {
		font-size: 1.1em;
	}

	.rule-summary {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		margin: 0;
		flex: 1 1 12em;
	}

	.edit-error {
		flex-basis: 100%;
		margin: 0;
	}

	.rule-actions {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}

	.nowrap {
		white-space: nowrap;
	}

	.time-pair {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: wrap;
	}

	.time-pair input {
		width: auto;
		flex: 1 1 7em;
		min-width: 0;
	}

	.add-card {
		display: grid;
		gap: 1rem;
		margin-top: 1rem;
		justify-items: start;
	}

	.calendar-card {
		display: grid;
		gap: 0.6rem;
		margin-top: 1rem;
		justify-items: start;
	}

	.connected {
		margin: 0;
		font-weight: 600;
	}

	.small {
		font-size: 0.85em;
	}

	.day-row {
		display: flex;
		gap: 0.4rem;
		flex-wrap: wrap;
	}

	.day-choice input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}

	.day-choice span {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 2.4em;
		height: 2.4em;
		border: 1px solid var(--border);
		border-radius: 50%;
		cursor: pointer;
		transition: background 0.12s;
	}

	.day-choice.weekend span {
		color: var(--accent-soft);
	}

	.day-choice input:checked + span {
		background: var(--accent);
		border-color: var(--accent);
		color: #fff;
		font-weight: 700;
	}

	.day-choice input:focus-visible + span {
		outline: 2px solid var(--accent);
	}

	.time-row {
		display: flex;
		align-items: end;
		gap: 0.6rem;
		flex-wrap: wrap;
	}

	.time-row label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85em;
		color: var(--text-dim);
	}

	.tilde {
		padding-bottom: 0.5em;
	}

	.time-row .muted {
		padding-bottom: 0.5em;
	}
</style>
