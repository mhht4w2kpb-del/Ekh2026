// "الفائض اليومي": what is left of the daily allowance at the end of each day rolls into a pot
// automatically. The pot then covers days that went over the daily limit and weeks that went
// over the weekly allowance. It is worked out from the recorded transactions every time, never
// stored, so editing an old transaction corrects it and two devices can never count it twice.
import { computeWindow, keyOf, parseKey, addDays, inWindow } from './period.mjs';

/**
 * @param {{transactions: any[], plan: any, rolloverDates?: string[]}} state
 * @param {Date} now
 */
export function computeDailySurplus(state, now = new Date()) {
  const plan = state.plan || {};
  const limit = Number(plan.dailyLimit) || 0;
  const weekLimit = Number(plan.weeklyLimit) || 0;
  const weekStart = Number(plan.weekStart || 0);
  const cycle = computeWindow({ ...plan, periodType: 'monthly' }, 0, now);
  const todayKey = keyOf(now);
  // days already moved by hand with the old "ترحيل" button are not counted again
  const manual = new Set(state.rolloverDates || []);

  // Count only from the first day the user started recording, not from before they used the app.
  let firstKey = null;
  for (const t of state.transactions || []) if (t.date && t.kind !== 'claim' && (!firstKey || t.date < firstKey)) firstKey = t.date;
  const fromKey = firstKey && firstKey > cycle.startKey ? firstKey : cycle.startKey;

  const daily = {}, weekly = {};
  // cards handed to someone else (the driver, the coffee man) have their own allowance, not the owner's
  const delegated = new Set((state.cards || []).filter(c => c.holder).map(c => c.id));
  for (const t of state.transactions || []) {
    if (t.kind !== 'out' || !inWindow(t.date, cycle) || delegated.has(t.cardId)) continue;
    const a = Number(t.amount) || 0;
    if (t.bucket === 'daily') daily[t.date] = (daily[t.date] || 0) + a;
    else if (t.bucket === 'weekly') weekly[t.date] = (weekly[t.date] || 0) + a;
  }

  let earned = 0, coveredDaily = 0, yesterday = null;
  const days = [];
  for (let d = cycle.start; firstKey && keyOf(d) <= cycle.endKey && keyOf(d) < todayKey; d = addDays(d, 1)) {
    const k = keyOf(d);
    if (k < fromKey) continue;
    const s = Math.round((limit - (daily[k] || 0)) * 100) / 100;
    days.push({ date: k, spent: daily[k] || 0, surplus: s });
    if (s >= 0) { if (!manual.has(k)) earned += s; }
    else coveredDaily += -s;
    yesterday = { date: k, surplus: s };
  }

  // weekly overspend inside this cycle (weeks cut by the cycle edges get a share of the allowance)
  const weeks = new Map();
  const last = todayKey < cycle.endKey ? todayKey : cycle.endKey;
  for (let d = cycle.start; keyOf(d) <= last; d = addDays(d, 1)) {
    const back = (d.getDay() - weekStart + 7) % 7;
    const wk = keyOf(addDays(d, -back));
    const w = weeks.get(wk) || { days: 0, spent: 0 };
    w.days++; w.spent += weekly[keyOf(d)] || 0;
    weeks.set(wk, w);
  }
  let coveredWeekly = 0, week = null;
  const todayBack = (now.getDay() - weekStart + 7) % 7;
  const thisWeek = keyOf(addDays(now, -todayBack));
  for (const [wk, w] of weeks) {
    // the current week gets its full allowance; a week cut by the cycle start gets its share
    const inCycleDays = wk < cycle.startKey ? 7 - Math.round((cycle.start - parseKey(wk)) / 864e5) : 7;
    const allowance = weekLimit * Math.min(7, Math.max(1, inCycleDays)) / 7;
    const over = Math.max(0, w.spent - allowance);
    coveredWeekly += over;
    if (wk === thisWeek) {
      const from = wk < cycle.startKey ? cycle.startKey : wk;
      week = { from, to: keyOf(addDays(parseKey(wk), 6)), days: Math.min(7, Math.max(1, inCycleDays)), allowance: Math.round(allowance * 100) / 100,
        spent: Math.round(w.spent * 100) / 100, left: Math.round((allowance - w.spent) * 100) / 100 };
    }
  }

  const r2 = n => Math.round(n * 100) / 100;
  // Two separate pots, so each is easy to read: the daily surplus (unspent daily allowance minus days
  // that went over) and this week's own allowance. The weekly overage is shown on its own, not taken
  // out of the daily surplus.
  const balance = r2(earned - coveredDaily);
  const weeklyDeficit = r2(coveredWeekly);
  const spentToday = daily[todayKey] || 0;
  const available = Math.max(0, balance);
  return {
    balance, available, earned: r2(earned), coveredDaily: r2(coveredDaily), coveredWeekly: r2(coveredWeekly), weeklyDeficit, week,
    yesterday, days, cycle, fromKey: firstKey ? fromKey : null,
    today: {
      limit, spent: r2(spentToday),
      left: r2(limit - spentToday),                       // before the pot
      leftWithPot: r2(limit - spentToday + available),   // what can still be spent today
      overBeyondPot: r2(Math.max(0, spentToday - limit - available)),
    },
  };
}
