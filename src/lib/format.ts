const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export function formatSlot(slot: {
  date: string;
  startTime: string;
  label: string;
}): string {
  const [y, m, d] = slot.date.split("-").map(Number);
  const wd = WEEKDAYS[new Date(y, m - 1, d).getDay()];
  const base = `${m}/${d}(${wd}) ${slot.startTime}`;
  return slot.label ? `${base} ${slot.label}` : base;
}

// 2 段で 1 つの「登録できるドメイン」になる主な接尾辞。ここに当たるときは末尾 3 ラベルを domain にする。
const MULTI_LABEL_SUFFIXES = new Set([
  "co.jp",
  "ne.jp",
  "or.jp",
  "ac.jp",
  "go.jp",
  "gr.jp",
  "ed.jp",
  "ad.jp",
  "lg.jp",
  "co.uk",
  "org.uk",
  "ac.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.kr",
  "com.cn",
  "com.tw",
  "com.br",
  "workers.dev",
  "pages.dev",
  "github.io",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "web.app",
  "firebaseapp.com",
  "appspot.com",
  "azurewebsites.net",
  "cloudfront.net",
  "fly.dev",
  "onrender.com",
]);

/**
 * 同意画面でホスト名を見せるための分割。登録できるドメイン(例 evil.example、evil.co.jp)を domain、その前を prefix にする。
 * 末尾のドット(`evil.example.`)は外してから分ける。IP アドレス・1 ラベル(localhost)は全体を domain にする。
 */
export function splitHost(raw: string): { prefix: string; domain: string } {
  const host = raw.replace(/\.+$/, "");
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host))
    return { prefix: "", domain: host };
  const labels = host.split(".");
  const n =
    labels.length >= 3 &&
    MULTI_LABEL_SUFFIXES.has(labels.slice(-2).join(".").toLowerCase())
      ? 3
      : 2;
  if (labels.length <= n) return { prefix: "", domain: host };
  const domain = labels.slice(-n).join(".");
  return { prefix: host.slice(0, host.length - domain.length), domain };
}
