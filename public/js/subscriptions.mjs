// Recurring charges (Netflix, Google One, a gym...): the same shop, about the same amount, about a
// month (or a year) apart. Found from the transactions themselves; nothing to set up.

const KNOWN = /netflix|نتفليكس|spotify|سبوتيفاي|shahid|شاهد|osn|anghami|أنغامي|google\s*\*?\s*one|youtube|apple\.com|icloud|itunes|claude|anthropic|openai|chatgpt|microsoft|xbox|playstation|psn|steam ?sub|disney|amazon ?prime|stc ?tv|jawwy|twitter|x premium|linkedin|adobe|canva|dropbox|notion|figma|gym|نادي|fitness|اشتراك/i;

export const subKey = name => String(name || '').toLowerCase()
  .replace(/\b\d{2,}[a-z]*\b/g, ' ')          // terminal / reference numbers: "GOOGLE*ONE 14M"
  .replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const dayMs = 864e5;
const parse = k => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d); };
const fmtKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * @returns {{key:string, name:string, amount:number, every:'month'|'year', last:string, next:string, count:number, known:boolean}[]}
 */
export function detectSubscriptions(transactions, todayKey) {
  const groups = new Map();
  for (const t of transactions || []) {
    if (t.kind !== 'out' || !t.date || t.obligationId) continue;
    const k = subKey(t.merchantRaw || t.merchant);
    if (!k || k === 'عملية بنكية') continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const today = parse(todayKey);
  const out = [];
  for (const [key, list] of groups) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    const last = list[list.length - 1];
    const amount = Number(last.amount) || 0;
    const known = KNOWN.test(`${last.merchantRaw || ''} ${last.merchant || ''}`);
    // same price, give or take 10% (exchange rates move foreign subscriptions a little)
    const same = list.filter(t => Math.abs((Number(t.amount) || 0) - amount) <= Math.max(1, amount * 0.1));
    // one charge per month at most counts (two Steam purchases on one day are not a subscription)
    const months = [...new Map(same.map(t => [t.date.slice(0, 7), t])).values()];
    let every = null;
    if (months.length >= 2) {
      const gaps = months.slice(1).map((t, i) => (parse(t.date) - parse(months[i].date)) / dayMs);
      if (gaps.every(g => g >= 25 && g <= 36)) every = 'month';
      else if (gaps.every(g => g >= 350 && g <= 380)) every = 'year';
    } else if (known && months.length === 1) every = 'month';
    if (!every) continue;
    const lastDate = parse(months[months.length - 1].date);
    // a monthly charge that hasn't come for two months has been cancelled
    if ((today - lastDate) / dayMs > (every === 'month' ? 62 : 400)) continue;
    const next = new Date(lastDate);
    if (every === 'month') next.setMonth(next.getMonth() + 1); else next.setFullYear(next.getFullYear() + 1);
    out.push({ key, name: last.merchant, amount, every, last: months[months.length - 1].date, next: fmtKey(next), count: months.length, known });
  }
  return out.sort((a, b) => a.next.localeCompare(b.next));
}

/** What the subscriptions cost per month (a yearly one counts a twelfth). */
export function monthlySubscriptionCost(subs) {
  return Math.round(subs.reduce((s, x) => s + (x.every === 'year' ? x.amount / 12 : x.amount), 0) * 100) / 100;
}
