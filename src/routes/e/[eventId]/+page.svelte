<script lang="ts">
	import { enhance } from '$app/forms';
	import { afterNavigate, invalidateAll, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, tick } from 'svelte';
	import { authClient } from '$lib/auth-client';
	import MarkSelector from '$lib/components/MarkSelector.svelte';
	import SectionTitle from '$lib/components/SectionTitle.svelte';
	import StatusChip from '$lib/components/StatusChip.svelte';
	import { withConfirm } from '$lib/confirm';
	import { formatSlot } from '$lib/format';
	import { toast } from '$lib/toast.svelte';

	let { data, form } = $props();

	let submitting = $state(false);
	let ownerBusy = $state(false);
	// 狭い画面では長いタイトルを 3 行で省略する。実際に省略されたときだけ「全文を見る」を出す
	let titleExpanded = $state(false);
	let titleClamped = $state(false);
	let titleEl = $state<HTMLHeadingElement>();
	$effect(() => {
		const el = titleEl;
		if (!el) return;
		void data.event.title;
		const measure = () => {
			// 展開中は省略されないので、たたんだ状態で測った値を保つ
			if (!titleExpanded) titleClamped = el.scrollHeight > el.clientHeight + 1;
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	});
	// 下書き(未保存の提案)がある状態は最初から「未送信の変更あり」として扱う
	let dirty = $state(false);
	$effect(() => {
		dirty = data.authed && !data.blockedReason && Object.keys(data.suggestions).length > 0;
	});

	const markSymbol = { yes: '○', maybe: '△', no: '×' } as const;

	const ogDescription = $derived(
		data.authed
			? `${data.event.venue ? `@ ${data.event.venue} ` : ''}候補の日時ごとに、誰が行けるかがひと目でわかります。`
			: `${data.event.venue ? `@ ${data.event.venue} ` : ''}候補${data.slotCount}件・${data.participantCount}人が回答中。あなたはいつ行ける?`
	);

	const confirmedSlot = $derived.by(() => {
		if (!data.authed || !data.event.confirmedSlotId) return null;
		return data.detail.slots.find((s) => s.id === data.event.confirmedSlotId) ?? null;
	});

	// 自分以外の参加者(自分の回答は「あなた」列に出す)
	const others = $derived(
		data.authed ? data.detail.participants.filter((p) => p.id !== data.myParticipantId) : []
	);

	// 最有力スロット: 中止以外で ○ 最多(タイなら △ で比較)。回答ゼロなら強調なし
	const bestSlotId = $derived.by(() => {
		if (!data.authed) return null;
		let best: string | null = null;
		let bestYes = 0;
		let bestMaybe = 0;
		for (const slot of data.detail.slots) {
			if (slot.isCancelled) continue;
			const c = data.detail.counts[slot.id];
			if (!c || c.yes === 0) continue;
			if (c.yes > bestYes || (c.yes === bestYes && c.maybe > bestMaybe)) {
				best = slot.id;
				bestYes = c.yes;
				bestMaybe = c.maybe;
			}
		}
		return best;
	});

	// 共有する URL。LINE で開かれたとき外部ブラウザへ回す(アプリ内ブラウザでは Google ログインが通らないため)
	const shareUrl = $derived(page.url.origin + `/e/${data.event.id}?openExternalBrowser=1`);

	// 作成直後(?created=1)は文言を変える。SSR でも同じ表示にするため初期値は URL から取る
	let justCreated = $state(page.url.searchParams.get('created') === '1');
	// 主催者には、募集中のうち、作成直後と自分以外の回答がまだ無いあいだ、共有カードを主ボタンとして出す
	const showShareCard = $derived(
		data.authed &&
			data.isOwner &&
			data.event.status === 'open' &&
			(justCreated || others.length === 0)
	);
	// コピーに失敗したとき、カードの外でも URL を選べるように出す
	let urlFallback = $state(false);
	let urlInput = $state<HTMLInputElement>();

	// LINE のアプリ内ブラウザ(UA に Line/)では、ティーザーで外部ブラウザを案内する
	let inLineApp = $state(false);

	onMount(() => {
		inLineApp = /\bLine\//.test(navigator.userAgent);
	});

	// 再読込や URL のコピーで「できました」が再び出ないよう、表示したら消す。
	// 初回表示の afterNavigate はルーターの初期化完了より前に呼ばれるので、tick() を待ってから行う
	afterNavigate(async () => {
		if (!page.url.searchParams.has('created')) return;
		await tick();
		const url = new URL(page.url);
		url.searchParams.delete('created');
		replaceState(url, page.state);
	});

	async function shareEvent() {
		if (navigator.share) {
			try {
				await navigator.share({ title: data.event.title, url: shareUrl });
				return;
			} catch (e) {
				// 共有シートを閉じただけならエラーにしない
				if (e instanceof DOMException && e.name === 'AbortError') return;
			}
		}
		await copyShareUrl();
	}

	// ティーザーから直接 Google ログインを始め、ログイン後はこのページへ戻す。
	// JS が無いときはリンク先の /login に進む
	let signingIn = $state(false);
	let signInError = $state('');
	async function signInFromTeaser(e: MouseEvent) {
		e.preventDefault();
		if (signingIn) return;
		signingIn = true;
		signInError = '';
		const { error } = await authClient.signIn.social({
			provider: 'google',
			callbackURL: `/e/${data.event.id}`
		});
		if (error) {
			signInError = 'ログインに失敗しました。少し待ってからもう一度お試しください。';
			signingIn = false;
		}
	}

	async function copyShareUrl() {
		try {
			await navigator.clipboard.writeText(shareUrl);
			toast('URL をコピーしました');
		} catch {
			urlFallback = true;
			toast('コピーできませんでした。表示した URL を長押ししてコピーしてください', { kind: 'error' });
			await tick();
			urlInput?.focus();
			urlInput?.select();
		}
	}

	// 主催者クイック操作(manage のアクションへ POST → 成功したら再読込)
	function ownerAction(message?: string) {
		return ({ cancel }: { cancel: () => void }) => {
			if (message && !confirm(message)) {
				cancel();
				return;
			}
			ownerBusy = true;
			return async ({ result }: { result: { type: string } }) => {
				ownerBusy = false;
				await invalidateAll();
				// 通信断・セッション切れ(error / redirect)を成功と見なさない
				if (result.type === 'success') {
					toast('反映しました');
				} else {
					toast('操作できませんでした。主催者メニューから確認してください', { kind: 'error' });
				}
			};
		};
	}
</script>

<!-- Google から「戻る」で bfcache 復帰したとき、接続中のままにしない -->
<svelte:window onpageshow={() => (signingIn = false)} />

<svelte:head>
	<title>{data.event.title} — 幕間 makuai</title>
	<meta name="description" content={ogDescription} />
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content="幕間 makuai" />
	<meta property="og:title" content="{data.event.title} — 幕間 makuai" />
	<meta property="og:description" content={ogDescription} />
	<meta property="og:url" content={page.url.origin + `/e/${data.event.id}`} />
	<meta property="og:image" content={page.url.origin + '/ogp.png'} />
	<meta name="twitter:card" content="summary_large_image" />
</svelte:head>

{#if !data.authed}
	<!-- 未ログイン: ティーザー(回答状況・メンバーはログイン後) -->
	<section class="teaser">
		<div class="card teaser-card">
			<StatusChip status={data.event.status} />
			<h1>{data.event.title}</h1>
			{#if data.event.venue}<p class="muted">@ {data.event.venue}</p>{/if}
			<p class="teaser-stats">
				候補 <strong>{data.slotCount}</strong> 件 ・
				{#if data.participantCount > 0}
					<strong>{data.participantCount}</strong> 人が回答中
				{:else}
					一番乗りで回答しよう
				{/if}
			</p>
			{#if signInError}
				<p class="error-note">{signInError}</p>
			{/if}
			{#if inLineApp}
				<p class="line-note small">LINE の中ではログインできないことがあります。Safari / Chrome で開いてください。</p>
			{/if}
			<a
				href="/login?redirectTo=/e/{data.event.id}"
				class="btn btn-primary"
				class:disabled={signingIn}
				aria-disabled={signingIn}
				onclick={signInFromTeaser}
			>
				{signingIn ? '接続中…' : 'Google でログインして回答する'}
			</a>
			<p class="muted small">回答にはログインが必要です。みんなの回答もログイン後に見られます。</p>
			<!-- 候補の日時だけ見せる(誰が行けるかはログイン後) -->
			{#if data.slots.length > 0}
				<ul class="teaser-slots" aria-label="候補の日時">
					{#each data.slots as slot, i (i)}
						<li class:cancelled={slot.isCancelled}>
							<span class="slot-text">{formatSlot({ ...slot, label: '' })}</span>
							{#if slot.label}<span class="slot-text slot-label">{slot.label}</span>{/if}
							{#if slot.isCancelled}<span class="chip chip-cancelled">中止</span>{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</section>
{:else}
	<div class="event-head">
		<div>
			<h1 class="event-title" class:expanded={titleExpanded} bind:this={titleEl}>{data.event.title}</h1>
			{#if titleClamped}
				<button
					type="button"
					class="title-toggle"
					aria-expanded={titleExpanded}
					onclick={() => (titleExpanded = !titleExpanded)}
				>
					{titleExpanded ? 'たたむ' : '全文を見る'}
				</button>
			{/if}
			<p class="muted">
				{#if data.event.venue}@ {data.event.venue}{/if}
				{#if data.group}
					<a href="/groups/{data.group.id}" class="chip chip-group">👥 {data.group.name}</a>
				{/if}
			</p>
		</div>
		<StatusChip status={data.event.status} />
	</div>

	{#if data.event.memo}
		<p class="memo card">{data.event.memo}</p>
	{/if}

	{#if confirmedSlot}
		<div class="confirmed-banner">
			<span>🎫 <strong>{formatSlot(confirmedSlot)}</strong> に決定!当日をお楽しみに。</span>
			<span class="calendar-links">
				<a href="/e/{data.event.id}/calendar.ics" class="btn btn-sm" download>📅 .ics で追加</a>
				<a href={data.googleCalendarUrl} class="btn btn-sm" target="_blank" rel="noopener noreferrer">
					Google カレンダーで開く
				</a>
			</span>
		</div>
	{/if}
	<!-- 停止の案内はここ 1 か所。主催者には待たせる文言ではなく再開ボタンを出す -->
	{#if data.event.status === 'suspended'}
		<div class="notice-banner">
			{#if data.isOwner}
				<span>⏸ 募集を止めています。再開すると、またみんなが回答できます。</span>
				<form
					method="POST"
					action="/e/{data.event.id}/manage?/reopen"
					use:enhance={ownerAction()}
				>
					<button class="btn btn-sm btn-primary" disabled={ownerBusy}>▶ 再開する</button>
				</form>
			{:else}
				<span>⏸ {data.blockedReason}</span>
			{/if}
		</div>
	{/if}

	{#if showShareCard}
		<section class="card share-card" aria-labelledby="share-title">
			<p class="share-title" id="share-title">
				{justCreated ? 'できました! メンバーに送りましょう' : 'メンバーに URL を送って、回答を集めましょう'}
			</p>
			<button type="button" class="btn btn-primary share-main" onclick={shareEvent}>
				LINE などで送る
			</button>
			<div class="share-url-row">
				<input
					type="text"
					class="share-url"
					readonly
					value={shareUrl}
					aria-label="共有 URL"
					bind:this={urlInput}
					onfocus={(e) => e.currentTarget.select()}
				/>
				<button type="button" class="btn btn-sm" onclick={copyShareUrl}>コピー</button>
			</div>
		</section>
	{/if}

	<div class="toolbar">
		{#if !showShareCard}
			<button class="btn btn-sm" onclick={shareEvent}>URL を送る</button>
		{/if}
		{#if data.isOwner}
			<a href="/e/{data.event.id}/manage" class="btn btn-sm">主催者メニュー</a>
		{/if}
	</div>
	{#if urlFallback && !showShareCard}
		<input
			type="text"
			class="share-url share-url-fallback"
			readonly
			value={shareUrl}
			aria-label="共有 URL"
			bind:this={urlInput}
			onfocus={(e) => e.currentTarget.select()}
		/>
	{/if}

	{#if data.isOwner}
		<!-- 主催者の高頻度操作(候補の編集・削除は主催者メニューへ) -->
		<details class="owner-quick card">
			<summary>⚡ クイック操作(確定・募集停止)</summary>
			<div class="owner-quick-body">
				<form
					method="POST"
					action="/e/{data.event.id}/manage?/{data.event.status === 'open' ? 'suspend' : 'reopen'}"
					use:enhance={ownerAction()}
				>
					<button class="btn btn-sm" disabled={ownerBusy}>
						{data.event.status === 'open' ? '⏸ 募集停止にする' : '▶ 募集を再開する'}
					</button>
				</form>
				<form
					method="POST"
					action="/e/{data.event.id}/manage?/confirm"
					class="quick-confirm"
					use:enhance={ownerAction(
						confirmedSlot
							? '確定する候補を変更します。よろしいですか?'
							: 'この候補で確定します(あとから変更・解除もできます)。よろしいですか?'
					)}
				>
					<select name="slot_id" aria-label="確定する候補">
						{#each data.detail.slots.filter((s) => !s.isCancelled) as slot (slot.id)}
							<option
								value={slot.id}
								selected={slot.id === (data.event.confirmedSlotId ?? bestSlotId)}
							>
								{formatSlot(slot)}(○{data.detail.counts[slot.id].yes})
							</option>
						{/each}
					</select>
					<button class="btn btn-sm" disabled={ownerBusy}>
						🎫 {confirmedSlot ? '確定を変更' : 'この候補で確定'}
					</button>
				</form>
				{#if confirmedSlot}
					<form
						method="POST"
						action="/e/{data.event.id}/manage?/unconfirm"
						use:enhance={ownerAction('確定を解除します。よろしいですか?')}
					>
						<button class="btn btn-ghost btn-sm" disabled={ownerBusy}>確定を解除</button>
					</form>
				{/if}
			</div>
		</details>
	{/if}

	{#if form?.message}
		<p class="error-note">{form.message}</p>
	{/if}

	<SectionTitle>回答表</SectionTitle>
	{#if !data.blockedReason && Object.keys(data.suggestions).length > 0}
		<p class="suggestion-note">
			✨ あなたの<a href="/settings">都合ルール</a>とカレンダーから未回答分を下書きしました。確認して保存してください。
		</p>
	{/if}
	{#if data.calendarError}
		<p class="warn-note">
			⚠ カレンダーの空き状況を取得できませんでした(連携が切れている可能性があります)。<a href="/settings">設定</a>から確認してください。
		</p>
	{/if}

	<form
		method="POST"
		action="?/answer"
		oninput={() => (dirty = true)}
		use:enhance={({ formData, cancel }) => {
			const hasMark = [...formData].some(([k, v]) => k.startsWith('slot_') && v !== 'clear');
			if (!data.hasAnswered && !hasMark) {
				toast('○△× を 1 つ以上選んでください', { kind: 'error' });
				cancel();
				return;
			}
			submitting = true;
			return async ({ result, update }) => {
				submitting = false;
				// 通信断などではエラーページに置き換えず、入力を残してトーストで知らせる(#50)
				if (result.type === 'error') {
					toast('保存できませんでした。通信状況を確かめて、もう一度お試しください', { kind: 'error' });
					return;
				}
				await update({ reset: false });
				// 本文先頭のエラーは保存バーから見て画面外になりやすいので、トーストでも出す(#50)
				if (result.type === 'failure') {
					toast(String(result.data?.message ?? '保存できませんでした。もう一度お試しください'), {
						kind: 'error'
					});
				}
				if (result.type === 'success') {
					dirty = false;
					toast('回答を保存しました🎟️');
					if (!data.hasAutoSetup) {
						toast('都合ルールやカレンダー連携で、次からは自動で下書きされます', {
							kind: 'info',
							href: '/settings',
							linkText: '設定する',
							durationMs: 8000
						});
					}
				}
			};
		}}
	>
		<p class="mark-legend" id="mark-legend">
			<span class="mark-yes">○</span> 行ける /
			<span class="mark-maybe">△</span> たぶん /
			<span class="mark-no">×</span> 行けない{#if !data.blockedReason}・もう一度押すと未回答{/if}
		</p>
		<div class="matrix-wrap">
			<table class="matrix">
				<thead>
					<tr>
						<th class="slot-col">候補の日時</th>
						<th class="count-col">集計</th>
						<th class="me-col">あなた</th>
						{#each others as p (p.id)}
							<th class="person-col" title={p.name}>
								{#if p.image}
									<img src={p.image} alt="" class="avatar" referrerpolicy="no-referrer" />
								{/if}
								<span class="person-name">{p.name}</span>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each data.detail.slots as slot (slot.id)}
						{@const counts = data.detail.counts[slot.id]}
						{@const suggested =
							!slot.isCancelled && !data.myMarks[slot.id] ? data.suggestions[slot.id] : undefined}
						{@const isConfirmed = slot.id === data.event.confirmedSlotId}
						<tr
							class:cancelled={slot.isCancelled}
							class:best={slot.id === bestSlotId && !confirmedSlot}
							class:confirmed={isConfirmed}
						>
							<td class="slot-col">
								<span class="slot-when slot-text">{formatSlot({ ...slot, label: '' })}</span>
								<!-- 1 行目は日付と時刻だけ。印は幅を取るので 2 行目に置く -->
								{#if slot.label || slot.isCancelled || isConfirmed || suggested}
									<span class="slot-sub">
										{#if isConfirmed}🎫{/if}
										{#if slot.label}<span class="slot-text">{slot.label}</span>{/if}
										{#if slot.isCancelled}<span class="chip chip-cancelled">中止</span>{/if}
										{#if suggested}<span class="suggested-tag">✨</span>{/if}
									</span>
								{/if}
							</td>
							<td class="count-col">
								<span class="count-yes">○{counts.yes}</span>
								<span class="count-maybe">△{counts.maybe}</span>
							</td>
							<td class="me-col">
								{#if slot.isCancelled}
									<span class="mark-cell mark-{data.myMarks[slot.id] ?? 'none'}">
										{data.myMarks[slot.id] ? markSymbol[data.myMarks[slot.id]] : '−'}
									</span>
								{:else}
									<MarkSelector
										name="slot_{slot.id}"
										value={data.myMarks[slot.id]}
										{suggested}
										includeClear
										compact
										disabled={Boolean(data.blockedReason)}
										label={formatSlot(slot)}
										describedby="mark-legend"
									/>
								{/if}
							</td>
							{#each others as p (p.id)}
								{@const mark = data.detail.marks[p.id]?.[slot.id]}
								<td class="mark-cell mark-{mark ?? 'none'}">
									{mark ? markSymbol[mark] : '−'}
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
			<!-- 主催者には上の共有カードが出るので、ここは主催者でない人向けの文言だけ -->
			{#if others.length === 0 && !data.isOwner}
				<p class="muted">回答が集まるのを待ちましょう。</p>
			{/if}
		</div>

		<SectionTitle>詳細</SectionTitle>
		<div class="card detail-card">
			<label class="display-name">
				この調整での表示名(空欄なら Google の名前)
				<input
					type="text"
					name="display_name"
					value={data.myDisplayName}
					maxlength="30"
					placeholder={data.user?.name ?? ''}
					disabled={Boolean(data.blockedReason)}
				/>
			</label>
		</div>

		{#if dirty && !data.blockedReason}
			<div class="save-bar">
				<span class="save-bar-note">未保存の回答があります</span>
				<button type="submit" class="btn btn-primary" disabled={submitting}>
					{submitting ? '保存中…' : data.hasAnswered ? '回答を保存する' : '参加表明する'}
				</button>
			</div>
		{/if}
	</form>

	{#if data.hasAnswered}
		<div class="leave-row">
			<form
				method="POST"
				action="?/leave"
				use:enhance={withConfirm(
					'この調整から退出します。あなたの回答はすべて消えます。よろしいですか?'
				)}
			>
				<button class="btn btn-ghost btn-sm">この調整から退出する</button>
			</form>
		</div>
	{/if}
{/if}

<style>
	.teaser {
		display: flex;
		justify-content: center;
		padding: 2.5rem 0;
	}

	.teaser-card {
		max-width: 480px;
		width: 100%;
		text-align: center;
		display: grid;
		gap: 0.7rem;
		justify-items: center;
		padding: 2.2rem 2rem;
	}

	.teaser-card h1 {
		margin: 0.2rem 0 0;
		font-size: 1.5rem;
	}

	.teaser-stats strong {
		color: var(--gold);
		font-size: 1.2em;
	}

	.teaser-slots {
		list-style: none;
		margin: 0;
		padding: 0;
		width: 100%;
		max-width: 20rem;
		display: grid;
		text-align: left;
	}

	.teaser-slots li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 0.6rem;
		padding: 0.4rem 0.2rem;
		border-bottom: 1px solid var(--border);
		font-variant-numeric: tabular-nums;
	}

	.teaser-slots li:last-child {
		border-bottom: none;
	}

	.teaser-slots .slot-label {
		color: var(--text-dim);
		font-size: 0.9em;
	}

	.teaser-slots li.cancelled {
		color: var(--text-dim);
	}

	.teaser-slots li.cancelled .slot-text {
		text-decoration: line-through;
	}

	/* <a> には :disabled が効かないので、接続中は見た目と二重押しだけ止める */
	.teaser-card .btn.disabled {
		opacity: 0.45;
		pointer-events: none;
	}

	.small {
		font-size: 0.8em;
	}

	.line-note {
		color: var(--maybe);
	}

	.event-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.6rem 1rem;
		flex-wrap: wrap;
	}

	.event-head h1 {
		margin: 0 0 0.2rem;
	}

	.event-title {
		overflow-wrap: anywhere;
	}

	.title-toggle {
		all: unset;
		cursor: pointer;
		font-size: 0.85em;
		color: var(--accent-soft);
		display: inline-flex;
		align-items: center;
		min-height: 44px;
	}

	.title-toggle:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	@media (max-width: 560px) {
		.event-head h1 {
			font-size: 1.3rem;
		}

		.event-title:not(.expanded) {
			display: -webkit-box;
			-webkit-box-orient: vertical;
			-webkit-line-clamp: 3;
			line-clamp: 3;
			overflow: hidden;
		}
	}

	.memo {
		white-space: pre-wrap;
		padding: 0.8rem 1.2rem;
	}

	.confirmed-banner {
		background: color-mix(in srgb, var(--gold) 16%, transparent);
		border: 1px solid var(--gold);
		border-radius: var(--radius);
		padding: 0.9rem 1.2rem;
		margin: 1rem 0;
		font-size: 1.05em;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.8rem;
		flex-wrap: wrap;
	}

	.calendar-links {
		display: flex;
		gap: 0.5rem;
		flex-wrap: wrap;
	}

	.notice-banner {
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		padding: 0.8rem 1.2rem;
		margin: 1rem 0;
		color: var(--text-dim);
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.6rem;
	}

	.share-card {
		display: grid;
		gap: 0.8rem;
		margin: 1rem 0;
		border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
	}

	.share-title {
		margin: 0;
		font-weight: 700;
		font-size: 1.05em;
	}

	.share-main {
		justify-content: center;
		min-height: 48px;
		font-size: 1.02em;
	}

	.share-url-row {
		display: flex;
		gap: 0.5rem;
		align-items: center;
	}

	.share-url {
		min-width: 0;
		flex: 1;
		color: var(--text-dim);
	}

	.share-url-fallback {
		margin: -0.4rem 0 1rem;
	}

	.toolbar {
		display: flex;
		gap: 0.6rem;
		margin: 1rem 0;
		flex-wrap: wrap;
	}

	.owner-quick {
		padding: 0.6rem 1.1rem;
		margin-bottom: 1rem;
	}

	.owner-quick summary {
		cursor: pointer;
		color: var(--text-dim);
		font-size: 0.9em;
	}

	.owner-quick-body {
		display: flex;
		gap: 0.6rem;
		flex-wrap: wrap;
		align-items: center;
		padding-top: 0.8rem;
	}

	.quick-confirm {
		display: flex;
		gap: 0.4rem;
		align-items: center;
		flex-wrap: wrap;
	}

	.quick-confirm select {
		padding: 0.35em 0.5em;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--surface-2);
		color: var(--text);
		max-width: 16rem;
	}

	.warn-note {
		background: color-mix(in srgb, var(--maybe) 12%, transparent);
		border: 1px solid var(--maybe);
		border-radius: 8px;
		padding: 0.6em 1em;
		margin: 0.8em 0;
	}

	.suggestion-note {
		background: color-mix(in srgb, var(--gold) 12%, transparent);
		border: 1px solid var(--gold);
		border-radius: 8px;
		padding: 0.6em 1em;
		margin: 0.8em 0;
	}

	.suggested-tag {
		color: var(--gold);
		margin-left: 0.3em;
	}

	.matrix-wrap {
		overflow-x: auto;
	}

	.mark-legend {
		margin: 0.4em 0 0.6em;
		font-size: 0.85em;
		color: var(--text-dim);
	}

	.mark-legend span {
		font-weight: 700;
	}

	/* 固定した日時列の罫線が消えないよう separate にし、線は右と下だけ引いて二重にしない */
	.matrix {
		border-collapse: separate;
		border-spacing: 0;
		width: 100%;
	}

	.matrix th,
	.matrix td {
		border-right: 1px solid var(--border);
		border-bottom: 1px solid var(--border);
		padding: 0.5em 0.6em;
		text-align: center;
		white-space: nowrap;
	}

	.matrix thead th {
		border-top: 1px solid var(--border);
	}

	/* 日時は 2 行(日付と時刻 / ラベル)で細くし、右へ送っても残す。行の色が透けないよう不透明 */
	.matrix .slot-col {
		position: sticky;
		left: 0;
		z-index: 1;
		width: 7.5em;
		min-width: 7.5em;
		max-width: 7.5em;
		padding: 0.4em 0.5em;
		text-align: left;
		white-space: normal;
		line-height: 1.35;
		background: var(--bg);
		border-left: 1px solid var(--border);
	}

	.slot-when {
		display: block;
		font-size: 0.9em;
		white-space: nowrap;
	}

	.slot-sub {
		display: block;
		font-size: 0.8em;
		color: var(--text-dim);
		overflow-wrap: anywhere;
	}

	.matrix .me-col {
		padding: 0.3em 0.4em;
	}

	.me-col {
		background: color-mix(in srgb, var(--accent) 5%, transparent);
	}

	.person-col .avatar {
		width: 24px;
		height: 24px;
		border-radius: 50%;
		display: block;
		margin: 0 auto 0.15em;
	}

	.person-name {
		font-size: 0.8em;
		font-weight: 600;
		max-width: 6em;
		overflow: hidden;
		text-overflow: ellipsis;
		display: inline-block;
		vertical-align: bottom;
	}

	.count-yes {
		color: var(--yes);
		font-weight: 700;
	}

	.count-maybe {
		color: var(--maybe);
		margin-left: 0.4em;
	}

	.mark-cell {
		font-weight: 700;
		font-size: 1.05em;
	}

	.mark-yes {
		color: var(--yes);
	}

	.mark-maybe {
		color: var(--maybe);
	}

	.mark-no {
		color: var(--no);
	}

	.mark-none {
		color: var(--border);
	}

	tr.best {
		background: color-mix(in srgb, var(--yes) 8%, transparent);
	}

	tr.confirmed {
		background: color-mix(in srgb, var(--gold) 10%, transparent);
	}

	tr.best .slot-col {
		background: color-mix(in srgb, var(--yes) 8%, var(--bg));
	}

	tr.confirmed .slot-col {
		background: color-mix(in srgb, var(--gold) 10%, var(--bg));
	}

	/* 線は日時にだけ引く。記号に重ねると ⊖ に見えるので、記号は薄くするだけ */
	tr.cancelled .slot-col {
		color: var(--text-dim);
	}

	tr.cancelled .slot-text {
		text-decoration: line-through;
	}

	tr.cancelled .mark-cell,
	tr.cancelled .count-col {
		opacity: 0.45;
	}

	.detail-card {
		display: grid;
		gap: 0.8rem;
		margin-top: 1rem;
		justify-items: start;
	}

	.display-name {
		display: grid;
		gap: 0.3rem;
		font-size: 0.85em;
		color: var(--text-dim);
		width: 100%;
		max-width: 340px;
	}

	.save-bar {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 10;
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 1rem;
		padding: 0.7rem 1rem calc(0.7rem + env(safe-area-inset-bottom));
		background: color-mix(in srgb, var(--surface) 92%, transparent);
		backdrop-filter: blur(8px);
		border-top: 1px solid var(--border);
	}

	.save-bar-note {
		color: var(--gold);
		font-size: 0.9em;
	}

	.leave-row {
		margin-top: 2.5rem;
		padding-top: 1rem;
		border-top: 1px dashed var(--border);
		display: flex;
		justify-content: flex-end;
		/* 保存バーに隠れないよう余白 */
		margin-bottom: 4.5rem;
	}
</style>
