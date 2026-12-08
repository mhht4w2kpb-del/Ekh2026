// Things the app works out on its own from the transactions: where the balance is heading before
// payday, spending that is out of the ordinary, subscriptions that got dearer, Tabby/Tamara
// instalments, zakat, the seasons that need money put aside, and a weekly summary.
// All pure functions over plain data so they can be tested without the page.

const dayMs = 864e5;
export const parseKey = k => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d); };
export const keyOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
const daysBetween = (a, b) => Math.round((parseKey(b) - parseKey(a)) / dayMs);
const r2 = n => Math.round(n * 100) / 100;
const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

/**
 * Where the bank balance is heading until payday.
 * @param {{balance:number, today:string, payday:string, due:{date:string, amount:number, name:string}[], perDay:number}} o
 * @returns {{end:number, low:number, lowDate:string, short:null|{date:string, name:string}, days:number, dueTotal:number, spendTotal:number}}
 */
export function forecast({ balance, today, payday, due = [], perDay = 0 }) {
  const days = Math.max(0, daysBetween(today, payday));
  const items = due.filter(x => x.date >= today && x.date < payday).sort((a, b) => a.date.localeCompare(b.date));
  let bal = balance, low = balance, lowDate = today, short = null;
  for (let i = 0; i < days; i++) {
    const k = addDays(today, i);
    // today's spending has partly happened already; count half a day for it
    bal -= perDay * (i === 0 ? 0.5 : 1);
    for (const x of items.filter(x => x.date === k)) {
      bal -= Number(x.amount) || 0;
      if (bal < 0 && !short) short = { date: k, name: x.name };
    }
    if (bal < 0 && !short) short = { date: k, name: 'الصرف اليومي' };
    if (bal < low) { low = bal; lowDate = k; }
  }
  const dueTotal = items.reduce((s, x) => s + (Number(x.amount) || 0), 0);
  return { end: r2(bal), low: r2(low), lowDate, short, days, dueTotal: r2(dueTotal), spendTotal: r2(perDay * Math.max(0, days - 0.5)) };
}

/** Average spending per day over the last `window` days, leaving out obligations and big one-offs. */
export function dailyPace(outs, today, window = 30) {
  const from = addDays(today, -window);
  const list = outs.filter(t => t.kind === 'out' && t.date > from && t.date <= today && !t.obligationId && t.bucket !== 'fixed');
  const amounts = list.map(t => Number(t.amount) || 0);
  // a single big purchase (a phone, a ticket) is not the pace of every day
  const cap = Math.max(300, median(amounts) * 8);
  return r2(amounts.reduce((s, a) => s + Math.min(a, cap), 0) / window);
}

/**
 * Spending that is out of the ordinary.
 *   - a category this week is well above its usual week (the 8 weeks before),
 *   - one purchase is far bigger than usual purchases.
 * @returns {{type:'category'|'big', key?:string, amount:number, usual:number, times?:number, tx?:object}[]}
 */
export function unusual(outs, today, { minExtra = 100, ratio = 1.8 } = {}) {
  const alerts = [];
  const weekStart = addDays(today, -6);
  const histFrom = addDays(weekStart, -56);
  const spend = outs.filter(t => t.kind === 'out' && !t.obligationId && t.bucket !== 'fixed' && t.category !== 'transfer');
  const thisWeek = {}, before = {}, seen = {};
  for (const t of spend) {
    const c = t.category || 'other', a = Number(t.amount) || 0;
    if (t.date >= weekStart && t.date <= today) thisWeek[c] = (thisWeek[c] || 0) + a;
    else if (t.date >= histFrom && t.date < weekStart) { before[c] = (before[c] || 0) + a; seen[c] = (seen[c] || 0) + 1; }
  }
  const histWeeks = Math.max(1, Math.min(8, Math.ceil(daysBetween(spend.reduce((m, t) => t.date < m ? t.date : m, weekStart), weekStart) / 7)));
  for (const [c, a] of Object.entries(thisWeek)) {
    const usual = (before[c] || 0) / histWeeks;
    if ((seen[c] || 0) < 3) continue;              // too little to know what's usual yet
    if (a >= usual * ratio && a - usual >= minExtra) alerts.push({ type: 'category', key: c, amount: r2(a), usual: r2(usual), times: Math.round(a / Math.max(1, usual)) });
  }
  const hist = spend.filter(t => t.date >= addDays(today, -90) && t.date < weekStart).map(t => Number(t.amount) || 0);
  if (hist.length >= 10) {
    const usual = median(hist);
    for (const t of spend.filter(t => t.date >= addDays(today, -2) && t.date <= today)) {
      const a = Number(t.amount) || 0;
      if (a >= 300 && a >= usual * 6) alerts.push({ type: 'big', amount: r2(a), usual: r2(usual), tx: t });
    }
  }
  return alerts.sort((x, y) => (y.amount - y.usual) - (x.amount - x.usual));
}

/** Is this one purchase much bigger than usual? (for the shortcut reply) */
export function isBigPurchase(amount, recentAmounts) {
  if (recentAmounts.length < 10) return false;
  return amount >= 300 && amount >= median(recentAmounts) * 6;
}

/**
 * Subscriptions whose last charge is dearer (or cheaper) than the one before.
 * @param subs detectSubscriptions() output
 */
export function priceChanges(transactions, subs, keyFn) {
  const out = [];
  for (const s of subs) {
    const list = transactions.filter(t => t.kind === 'out' && keyFn(t.merchantRaw || t.merchant) === s.key && t.date).sort((a, b) => a.date.localeCompare(b.date));
    const byMonth = [...new Map(list.map(t => [t.date.slice(0, 7), t])).values()];
    if (byMonth.length < 2) continue;
    const last = Number(byMonth[byMonth.length - 1].amount) || 0, prev = Number(byMonth[byMonth.length - 2].amount) || 0;
    if (!prev || Math.abs(last - prev) < Math.max(1, prev * 0.05)) continue;
    out.push({ name: s.name, from: r2(prev), to: r2(last), up: last > prev, pct: Math.round((last - prev) / prev * 100), date: byMonth[byMonth.length - 1].date });
  }
  return out;
}

// ---------- Tabby / Tamara ----------
export const BNPL_RE = /tabby|tamara|تابي|تمارا/i;
export const bnplProvider = s => /tamara|تمارا/i.test(String(s || '')) ? 'تمارا' : /tabby|تابي/i.test(String(s || '')) ? 'تابي' : '';

/** Tabby/Tamara payments not yet tied to a plan, and not dismissed: candidates to ask about. */
export function bnplUnplanned(transactions, plans = []) {
  const used = new Set(plans.flatMap(p => p.txIds || []));
  return transactions.filter(t => t.kind === 'out' && !t.bnplSkip && !used.has(t.id)
    && (t.category === 'bnpl' || BNPL_RE.test(`${t.merchant || ''} ${t.merchantRaw || ''}`)));
}

/** Plan state: how many instalments are paid, what's left, when the next one is due. */
export function bnplStatus(plan, today) {
  const paid = (plan.txIds || []).length;
  const count = Math.max(1, Number(plan.count) || 4);
  const left = Math.max(0, count - paid);
  const inst = Number(plan.instalment) || 0;
  const start = parseKey(plan.start);
  const next = new Date(start); next.setMonth(next.getMonth() + paid);
  const nextKey = keyOf(next);
  return { paid, count, left, leftAmount: r2(left * inst), next: left ? nextKey : null, late: !!left && nextKey < today, done: !left };
}

/** A later Tabby/Tamara payment of the same instalment counts toward the oldest open plan of that provider. */
export function bnplMatch(plans, tx, today) {
  if (tx.kind !== 'out') return null;
  const prov = bnplProvider(`${tx.merchant || ''} ${tx.merchantRaw || ''}`);
  return plans.filter(p => !bnplStatus(p, today).done && (!prov || p.provider === prov) && Math.abs((Number(p.instalment) || 0) - (Number(tx.amount) || 0)) <= 1)
    .sort((a, b) => a.start.localeCompare(b.start))[0] || null;
}

// ---------- Zakat ----------
/**
 * Zakat due on money held for a lunar year (2.5%), when it reaches the nisab (85 g of gold).
 * @param {{wealth:number, debtsDue?:number, goldGram:number, start:string, today:string}} o  start = the day your zakat year began
 */
export function zakat({ wealth, debtsDue = 0, goldGram, start, today }) {
  const nisab = r2(85 * (Number(goldGram) || 0));
  const base = Math.max(0, (Number(wealth) || 0) - (Number(debtsDue) || 0));
  const due = nisab > 0 && base >= nisab ? r2(base * 0.025) : 0;
  let next = null, daysLeft = null;
  if (start) {
    // a Hijri year is 354 days; the next anniversary on or after today
    let k = start;
    while (k < today) k = addDays(k, 354);
    next = k; daysLeft = daysBetween(today, k);
  }
  return { nisab, base: r2(base), due, reached: due > 0, next, daysLeft };
}

// ---------- Seasons that need money put aside ----------
/** Next Gregorian date of a Hijri month/day, using the Umm al-Qura calendar when the browser has it. */
export function nextHijri(month, day, fromKey) {
  let fmt;
  try { fmt = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { month: 'numeric', day: 'numeric' }); } catch (e) { return null; }
  const d = parseKey(fromKey);
  for (let i = 0; i < 400; i++) {
    const parts = Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]));
    if (Number(parts.month) === month && Number(parts.day) === day) return keyOf(d);
    d.setDate(d.getDate() + 1);
  }
  return null;
}

export const SEASON_DEFAULTS = [
  { id: 'ramadan', name: 'رمضان', hijri: [9, 1], target: 1500 },
  { id: 'fitr', name: 'عيد الفطر', hijri: [10, 1], target: 2000 },
  { id: 'adha', name: 'عيد الأضحى', hijri: [12, 10], target: 2500 },
  { id: 'school', name: 'بداية المدارس', md: [8, 20], target: 1500 },
  { id: 'summer', name: 'سفرة الصيف', md: [7, 1], target: 5000 },
];

/** When each season comes next, and what to put aside every month to have its money ready. */
export function seasonPlan(seasons, today) {
  return seasons.filter(s => !s.off).map(s => {
    let date = s.date || null;
    if (!date && s.hijri) date = nextHijri(s.hijri[0], s.hijri[1], today);
    if (!date && s.md) {
      const y = parseKey(today).getFullYear();
      date = keyOf(new Date(y, s.md[0] - 1, s.md[1]));
      if (date < today) date = keyOf(new Date(y + 1, s.md[0] - 1, s.md[1]));
    }
    if (!date) return null;
    const days = daysBetween(today, date);
    const months = Math.max(1, Math.ceil(days / 30.4));
    const need = Math.max(0, (Number(s.target) || 0) - (Number(s.saved) || 0));
    return { ...s, date, days, months, need: r2(need), perMonth: r2(need / months) };
  }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- Weekly summary ----------
/** The last 7 days against the 7 before: spent, top category, biggest shop. */
export function weekSummary(outs, today) {
  const from = addDays(today, -6), prevFrom = addDays(today, -13);
  const spend = outs.filter(t => t.kind === 'out' && t.category !== 'transfer');
  const cur = spend.filter(t => t.date >= from && t.date <= today);
  const prev = spend.filter(t => t.date >= prevFrom && t.date < from);
  const sum = l => r2(l.reduce((s, t) => s + (Number(t.amount) || 0), 0));
  const top = (l, f) => { const m = {}; l.forEach(t => { const k = f(t); if (k) m[k] = (m[k] || 0) + (Number(t.amount) || 0); }); return Object.entries(m).sort((a, b) => b[1] - a[1])[0] || null; };
  const spent = sum(cur), before = sum(prev);
  return {
    from, to: today, spent, before, count: cur.length,
    change: before ? Math.round((spent - before) / before * 100) : null,
    topCategory: top(cur, t => t.category || 'other'),
    topShop: top(cur, t => t.merchant && t.merchant !== 'عملية بنكية' ? t.merchant : ''),
  };
}

// ---------- Refunds you are waiting for ----------
/** Purchases marked "waiting for a refund" that a later incoming amount (±1) has settled. */
export function matchRefunds(transactions) {
  const waiting = transactions.filter(t => t.kind === 'out' && t.refundWait && !t.refundedBy);
  const used = new Set(transactions.filter(t => t.refundedBy).map(t => t.refundedBy));
  const matches = [];
  for (const w of waiting.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) {
    const amt = Number(w.refundAmount || w.amount) || 0;
    const hit = transactions.find(t => t.kind === 'in' && !used.has(t.id) && (t.createdAt || 0) > (w.createdAt || 0)
      && Math.abs((Number(t.amount) || 0) - amt) <= 1 && t.category !== 'in_salary');
    if (hit) { used.add(hit.id); matches.push([w.id, hit.id]); }
  }
  return matches;
}
