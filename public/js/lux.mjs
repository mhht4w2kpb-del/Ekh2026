// Pure helpers for the home ring, the day timeline, categories and credit-card statements.
// No DOM here, so they can be tested on their own.

const pad = n => String(n).padStart(2, '0');
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const daysBetween = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 864e5);

/** Icon (lucide name) and colour for a category, from its key or its label. */
const CAT_STYLES = [
  [/coffee|قهو|مقاه|كافي/i, 'coffee', '#8b6cc7'],
  [/deliver|restaur|food|مطاع|توصيل|اكل|أكل|وجبات/i, 'utensils', '#d0643b'],
  [/grocer|super|بقال|سوبر|تموين|خضار/i, 'shopping-cart', '#4f9a5a'],
  [/shop|تسو|ملابس|مشتريات/i, 'shopping-bag', '#3d6fb6'],
  [/bnpl|تابي|تمارا|تقسيط/i, 'receipt', '#b08a3e'],
  [/car|fuel|transport|سيار|بنزين|وقود|نقل|مواصلات|صيانة/i, 'car', '#5f8a80'],
  [/health|pharm|صح|صيدل|علاج|مستشف/i, 'heart-pulse', '#2a9d8f'],
  [/bill|فواتير|التزام|كهرب|جوال|انترنت/i, 'file-text', '#a0526b'],
  [/fun|game|ترفي|العاب|ألعاب|سينما/i, 'gamepad-2', '#d89a2b'],
  [/sub|اشتراك/i, 'repeat', '#6c7fd8'],
  [/travel|سفر|طيران|فندق/i, 'plane', '#3a8fb7'],
  [/kids|school|اطفال|أطفال|مدارس|تعليم/i, 'graduation-cap', '#c2577a'],
  [/gift|هدي|عانية|مناسب/i, 'gift', '#b5527f'],
];
export function catStyle(key, label = '') {
  const s = `${key} ${label}`;
  for (const [re, icon, color] of CAT_STYLES) if (re.test(s)) return { icon, color };
  return { icon: 'circle-dot', color: '#8a8f98' };
}

/** Where in the day a transaction happened, in hours (0..24), or null if unknown. */
export function txHour(t, today) {
  let h = typeof t.hour === 'number' ? t.hour : null, min = null;
  if (t.createdAt) {
    const d = new Date(Number(t.createdAt));
    if (dayKey(d) === (t.date || today) && (h === null || d.getHours() === h)) { h = d.getHours(); min = d.getMinutes(); }
  }
  if (h === null) return null;
  return h + (min === null ? 0.5 : min / 60);
}

/** Today's spending laid on a 24-hour line: [{ id, at (0..1), hour, amount, merchant, category }] by time. */
export function dayLine(txs, today) {
  return txs.filter(t => t.kind === 'out' && t.date === today)
    .map(t => ({ t, h: txHour(t, today) }))
    .filter(x => x.h !== null)
    .sort((a, b) => a.h - b.h)
    .map(({ t, h }) => ({ id: t.id, at: h / 24, hour: h, amount: Number(t.amount) || 0, merchant: t.merchant || '', category: t.category }));
}

/** "9:54 ص" from hours like 9.9 */
export function clock(h) {
  let hh = Math.floor(h), mm = Math.round((h - hh) * 60);
  if (mm === 60) { hh += 1; mm = 0; }
  const ap = hh % 24 < 12 ? 'ص' : 'م';
  const h12 = hh % 12 || 12;
  return `${h12}:${pad(mm)} ${ap}`;
}

/**
 * A credit card's statement as of today.
 * card.credit = { limit, statementDay (1-28), dueDay (1-28), paid: { [statementCloseKey]: amount } }
 * txs: this card's transactions (out adds to what you owe; a refund "in" on the card takes off).
 */
export function creditStatus(card, txs, today) {
  const c = card.credit || {};
  const sd = Math.min(28, Math.max(1, Number(c.statementDay) || 1));
  const dd = Math.min(28, Math.max(1, Number(c.dueDay) || 25));
  const t = fromKey(today);
  const lastClose = t.getDate() >= sd ? new Date(t.getFullYear(), t.getMonth(), sd) : new Date(t.getFullYear(), t.getMonth() - 1, sd);
  const prevClose = new Date(lastClose.getFullYear(), lastClose.getMonth() - 1, sd);
  let due = new Date(lastClose.getFullYear(), lastClose.getMonth(), dd);
  if (due <= lastClose) due = new Date(lastClose.getFullYear(), lastClose.getMonth() + 1, dd);
  const lk = dayKey(lastClose), pk = dayKey(prevClose);
  const sum = (from, to) => txs.reduce((s, x) => {
    if (!x.date || x.date <= from || (to && x.date > to)) return s;
    const a = Number(x.amount) || 0;
    return x.kind === 'out' ? s + a : x.kind === 'in' ? s - a : s;
  }, 0);
  const statement = Math.max(0, sum(pk, lk));
  const next = Math.max(0, sum(lk, null));
  // a statement that was already due before the card was set up here is taken as paid
  const paidAmt = c.since && dayKey(due) < c.since ? statement : Number((c.paid || {})[lk]) || 0;
  const owed = Math.max(0, statement - paidAmt);
  const limit = Number(c.limit) || 0;
  const lastBuy = txs.filter(x => x.kind === 'out' && x.date > lk).map(x => x.date).sort().pop() || null;
  return {
    closeKey: lk, dueKey: dayKey(due), daysToDue: daysBetween(today, dayKey(due)),
    statement, paid: paidAmt, owed, next, limit,
    available: limit ? limit - owed - next : null,
    usedPct: limit ? Math.min(100, Math.round((owed + next) / limit * 100)) : null,
    lastBuy,
  };
}

/** Spending of one list compared with the same number of days at the start of the previous period. */
export function sameTimeChange(now, before) {
  if (!(before > 0)) return null;
  return Math.round((now - before) / before * 100);
}

/** Group spending by a key: [{ key, total, count }] largest first. */
export function groupBy(txs, keyFn) {
  const m = new Map();
  for (const t of txs) {
    const k = keyFn(t); if (!k) continue;
    const g = m.get(k) || { key: k, total: 0, count: 0 };
    g.total += Number(t.amount) || 0; g.count++;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

/** "صباح الخير" / "مساء الخير" */
export const greeting = h => (h >= 4 && h < 12 ? 'صباح الخير' : 'مساء الخير');

/**
 * A short report for any span of days, compared with the span before it.
 * txs: the transactions that count (own spending, no held cards). Keys are 'YYYY-MM-DD'.
 */
const NOT_INCOME = new Set(['in_loan', 'in_loan_back']);
export function periodReport(txs, from, to, prevFrom, prevTo) {
  const inR = (t, a, b) => t.date && t.date >= a && t.date <= b;
  const outs = txs.filter(t => t.kind === 'out');
  const cur = outs.filter(t => inR(t, from, to)), prev = prevFrom ? outs.filter(t => inR(t, prevFrom, prevTo)) : [];
  const sum = l => Math.round(l.reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
  const spent = sum(cur), before = sum(prev);
  const income = sum(txs.filter(t => t.kind === 'in' && inR(t, from, to) && !NOT_INCOME.has(t.category)));
  const days = daysBetween(from, to) + 1;
  return {
    from, to, days, spent, before, count: cur.length, income,
    change: sameTimeChange(spent, before),
    perDay: Math.round(spent / Math.max(1, days)),
    byCat: groupBy(cur, t => t.category || 'other'),
    byBucket: groupBy(cur, t => t.bucket || 'daily'),
    biggest: cur.reduce((b, t) => (!b || Number(t.amount) > Number(b.amount) ? t : b), null),
  };
}

/** Money lent (others owe you) and money borrowed or owed (you owe), still open, largest first. */
export function loansSummary(goals) {
  const open = type => goals.filter(g => g.type === type)
    .map(g => ({ g, rem: Math.max(0, Math.round(((Number(g.target) || 0) - (Number(g.paid) || 0)) * 100) / 100) }))
    .filter(x => x.rem > 0).sort((a, b) => b.rem - a.rem);
  const lent = open('lent'), owe = open('debt');
  const tot = l => Math.round(l.reduce((s, x) => s + x.rem, 0) * 100) / 100;
  return { lent, owe, lentTotal: tot(lent), oweTotal: tot(owe), closed: goals.filter(g => (g.type === 'lent' || g.type === 'debt') && (Number(g.target) || 0) > 0 && (Number(g.paid) || 0) >= Number(g.target)).length };
}
