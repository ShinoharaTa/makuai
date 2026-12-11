<script lang="ts">
	import type { Mark } from '$lib/server/db/schema';

	let {
		name,
		value = undefined,
		suggested = undefined,
		includeClear = false,
		compact = false,
		disabled = false,
		label,
		describedby = undefined
	}: {
		/** ラジオグループの name(例: slot_<id>) */
		name: string;
		/** 現在の自分の回答(未回答なら undefined) */
		value?: Mark;
		/** ルール/カレンダー由来の下書き(未回答時のみ有効) */
		suggested?: 'yes' | 'no';
		/** 選択中をもう一度押すと未回答に戻せるか(戻した行は clear を送る) */
		includeClear?: boolean;
		/** 記号のみの詰めた表示(マトリクスのセル内など) */
		compact?: boolean;
		disabled?: boolean;
		label: string;
		/** 操作の説明(凡例など)の要素 id */
		describedby?: string;
	} = $props();

	const choices = [
		{ value: 'yes', symbol: '○', label: '行ける' },
		{ value: 'maybe', symbol: '△', label: 'たぶん' },
		{ value: 'no', symbol: '×', label: '行けない' }
	];

	// 選択中の記号。押すと上書きし、保存後などで value / suggested が変わったら追従する
	let selected = $derived<string | undefined>(value ?? suggested);

	// 選択中の記号をもう一度押すと未回答に戻す。
	// 選択が変わらないラジオは input を出さないので、保存バーのために自分で通知する
	function clear(input: HTMLInputElement) {
		selected = undefined;
		input.checked = false;
		input.dispatchEvent(new Event('input', { bubbles: true }));
	}

	function toggle(e: MouseEvent & { currentTarget: HTMLInputElement }) {
		const input = e.currentTarget;
		if (includeClear && selected === input.value) clear(input);
		else selected = input.value;
	}

	// 選択中のラジオで Space を押しても click にならないので、キーボードでも戻せるようにする
	function toggleByKey(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
		if (e.key !== ' ' || !includeClear || selected !== e.currentTarget.value) return;
		e.preventDefault();
		clear(e.currentTarget);
	}
</script>

<div class="mark-group" class:compact role="radiogroup" aria-label={label} aria-describedby={describedby}>
	{#each choices as choice (choice.value)}
		<label class="mark-choice mark-choice-{choice.value}">
			<input
				type="radio"
				{name}
				value={choice.value}
				checked={selected === choice.value}
				{disabled}
				onclick={toggle}
				onkeydown={toggleByKey}
				aria-label="{label} {choice.label}"
			/>
			<span>{compact ? choice.symbol : `${choice.symbol} ${choice.label}`}</span>
		</label>
	{/each}
	{#if includeClear && selected === undefined}
		<!-- 未回答の行は従来どおり clear を送る -->
		<input type="hidden" {name} value="clear" {disabled} />
	{/if}
</div>

<style>
	.mark-group {
		display: flex;
		gap: 0.4rem;
	}

	.mark-choice input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}

	.mark-choice span {
		display: inline-block;
		padding: 0.3em 0.8em;
		border: 1px solid var(--border);
		border-radius: 999px;
		cursor: pointer;
		font-size: 0.9em;
		transition:
			background 0.12s,
			color 0.12s;
	}

	.mark-group.compact {
		gap: 6px;
	}

	.mark-group.compact .mark-choice span {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 40px;
		height: 40px;
		padding: 0;
		font-size: 1.05em;
	}

	.mark-choice input:disabled + span {
		opacity: 0.45;
		cursor: not-allowed;
	}

	.mark-choice input:focus-visible + span {
		outline: 2px solid var(--accent);
	}

	.mark-choice-yes input:checked + span {
		background: var(--yes);
		border-color: var(--yes);
		color: #10241d;
		font-weight: 700;
	}

	.mark-choice-maybe input:checked + span {
		background: var(--maybe);
		border-color: var(--maybe);
		color: #2a2010;
		font-weight: 700;
	}

	.mark-choice-no input:checked + span {
		background: var(--no);
		border-color: var(--no);
		color: #17121f;
		font-weight: 700;
	}

	/* モバイル: 通常表示はタップ領域を広げて等分(compact はセル内なのでそのまま) */
	@media (max-width: 560px) {
		.mark-group:not(.compact) {
			display: grid;
			grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
			gap: 0.4rem;
			width: 100%;
		}

		.mark-group:not(.compact) .mark-choice span {
			display: block;
			text-align: center;
			padding: 0.65em 0.4em;
			font-size: 1em;
		}
	}
</style>
