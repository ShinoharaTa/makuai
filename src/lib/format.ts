const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

export function formatSlot(slot: { date: string; startTime: string; label: string }): string {
	const [y, m, d] = slot.date.split('-').map(Number);
	const wd = WEEKDAYS[new Date(y, m - 1, d).getDay()];
	const base = `${m}/${d}(${wd}) ${slot.startTime}`;
	return slot.label ? `${base} ${slot.label}` : base;
}

/**
 * 同意画面でホスト名を見せるための分割。末尾 2 ラベル(例 evil.example)を domain、その前を prefix にする。
 * co.jp のような 2 段の TLD は考えない。IP アドレス・1 ラベル(localhost)は全体を domain にする。
 */
export function splitHost(host: string): { prefix: string; domain: string } {
	if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host)) return { prefix: '', domain: host };
	const labels = host.split('.');
	if (labels.length <= 2) return { prefix: '', domain: host };
	const domain = labels.slice(-2).join('.');
	return { prefix: host.slice(0, host.length - domain.length), domain };
}
