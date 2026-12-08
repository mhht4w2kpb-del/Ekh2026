// Inner budgets: a trip, a worker, a project... each one keeps its own money and its own
// transactions, apart from the general budget.
//
// A transaction belongs to an inner budget when:
//   1. it was put there by hand (t.budgetId), or taken out by hand (t.budgetId === ''), or
//   2. it was paid with a card linked to the budget, or
//   3. the budget is "open for new transactions" (a trip while travelling) and the transaction
//      arrived while it was open.
// This is worked out when reading, so transactions that arrive from the bank later still land right.

export const BUDGET_TYPES = { trip: 'سفر', person: 'شخص', project: 'مشروع', other: 'أخرى' };

const live = b => b && !b.archived;
const COUNTED = t => t && (t.kind === 'out' || t.kind === 'in');

/**
 * The inner budget a transaction belongs to, or null for the general budget.
 * A closed (archived) budget keeps what it had: its own transactions, its cards' transactions up to
 * the day it was closed, and what arrived while it was open. Nothing new goes into it.
 */
export function budgetOfTx(t, state) {
  const budgets = state.budgets || [];
  if (!budgets.length || !COUNTED(t)) return null;
  if (t.budgetId === '') return null;
  if (t.budgetId) return budgets.some(b => b.id === t.budgetId) ? t.budgetId : null;
  const at = Number(t.createdAt) || 0;
  const until = b => b.archived ? (Number(b.closedAt) || 0) : Infinity;
  if (t.cardId) {
    const byCard = budgets.find(b => (b.cardIds || []).includes(t.cardId) && at <= until(b));
    if (byCard) return byCard.id;
  }
  const open = budgets.find(b => b.autoFrom && at >= b.autoFrom && at <= Math.min(b.autoUntil || Infinity, until(b))
    && t.category !== 'in_salary' && !t.obligationId);
  return open ? open.id : null;
}

/** Closed budgets grouped by the month they were closed, newest first: [["2026-12", [budget...]], ...] */
export function archiveByMonth(state) {
  const groups = {};
  for (const b of (state.budgets || []).filter(x => x.archived)) {
    const d = new Date(Number(b.closedAt) || Number(b.createdAt) || 0);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    (groups[k] = groups[k] || []).push(b);
  }
  return Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0]))
    .map(([k, list]) => [k, list.sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0))]);
}

/** Transactions of the general budget (everything not in an inner budget). */
export function generalTransactions(state) {
  // a card marked "don't count" (a company card, someone else's account) stays out of the budget
  const off = new Set((state.cards || []).filter(c => c.excluded).map(c => c.id));
  const list = off.size ? (state.transactions || []).filter(t => !(t.cardId && off.has(t.cardId))) : (state.transactions || []);
  if (!(state.budgets || []).length) return list;
  return list.filter(t => !budgetOfTx(t, state));
}

/** Money in an inner budget, all time: what it started with, what came in, what went out. */
export function budgetBalance(state, id) {
  const b = (state.budgets || []).find(x => x.id === id);
  if (!b) return null;
  let spent = 0, added = 0, count = 0;
  for (const t of state.transactions || []) {
    if (budgetOfTx(t, state) !== id) continue;
    const a = Number(t.amount) || 0;
    if (t.kind === 'out') spent += a; else added += a;
    count++;
  }
  const opening = Number(b.opening) || 0;
  return { opening, added, spent, count, left: opening + added - spent };
}

/** Totals for a list of transactions: spent, came in, per category, per day. */
export function summarize(txs) {
  const out = { spent: 0, income: 0, count: 0, byCategory: {}, byDay: {}, outs: 0 };
  for (const t of txs) {
    if (!COUNTED(t)) continue;
    const a = Number(t.amount) || 0;
    out.count++;
    if (t.kind === 'out') {
      out.spent += a; out.outs++;
      const c = t.category || 'other';
      out.byCategory[c] = (out.byCategory[c] || 0) + a;
      if (t.date) out.byDay[t.date] = (out.byDay[t.date] || 0) + a;
    } else out.income += a;
  }
  return out;
}
