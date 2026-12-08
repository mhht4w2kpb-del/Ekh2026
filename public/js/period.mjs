// Budget period math (daily … annual, custom). Pure functions, shared with tests.
export const MONTHS_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
export const PERIOD_LABELS = { daily: 'يومي', weekly: 'أسبوعي', monthly: 'شهري', quarterly: 'ربع سنوي', semiannual: 'نصف سنوي', annual: 'سنوي', custom: 'مخصص' };
export const PERIOD_MONTHS = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };

export function keyOf(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
export function parseKey(k) { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); }
export function addDays(d, n) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; }
export function monthDate(idx, day) {
  const y = Math.floor(idx / 12), m = ((idx % 12) + 12) % 12;
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(day, last));
}
/**
 * Pay date in a month: the salary day, moved off the weekend the way Saudi payroll does it
 * (Friday -> Thursday before, Saturday -> Sunday after). shift = 'none' keeps the plain day.
 */
export function payDate(idx, day, shift = 'saudi') {
  const d = monthDate(idx, day);
  if (shift === 'none') return d;
  if (d.getDay() === 5) return addDays(d, -1);
  if (d.getDay() === 6) return addDays(d, 1);
  return d;
}
export function fmtDate(d, withYear = true) { return `${d.getDate()} ${MONTHS_AR[d.getMonth()]}${withYear ? ' ' + d.getFullYear() : ''}`; }
export function inWindow(dateKey, w) { return !!dateKey && dateKey >= w.startKey && dateKey <= w.endKey; }

/** The budget window containing `now`, shifted by `offset` periods. */
export function computeWindow(p, offset = 0, now = new Date()) {
  const type = p.periodType || 'monthly';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let start, end, months = null;
  if (type === 'custom') {
    start = p.customStart ? parseKey(p.customStart) : monthDate(today.getFullYear() * 12 + today.getMonth(), 1);
    end = p.customEnd ? parseKey(p.customEnd) : addDays(monthDate(today.getFullYear() * 12 + today.getMonth() + 1, 1), -1);
    if (end < start) [start, end] = [end, start];
  } else if (type === 'daily') {
    start = addDays(today, offset); end = start;
  } else if (type === 'weekly') {
    const diff = (today.getDay() - Number(p.weekStart || 0) + 7) % 7;
    start = addDays(today, -diff + offset * 7); end = addDays(start, 6);
  } else {
    const n = PERIOD_MONTHS[type] || 1;
    const day = Math.min(31, Math.max(1, Number(p.salaryDay) || 1));
    const shift = p.weekendShift || 'saudi';
    let idx = today.getFullYear() * 12 + today.getMonth();
    if (payDate(idx, day, shift) > today) idx -= 1;
    const ys = n === 1 ? 0 : Number(p.yearStartMonth || 0);
    const k = Math.floor((idx - ys) / n);
    const startIdx = ys + (k + offset) * n;
    start = payDate(startIdx, day, shift);
    end = addDays(payDate(startIdx + n, day, shift), -1);
    months = n;
  }
  const days = Math.round((end - start) / 864e5) + 1;
  if (months === null) months = days / 30.4375;
  const startKey = keyOf(start), endKey = keyOf(end), tKey = keyOf(today);
  const status = tKey < startKey ? 'future' : (tKey > endKey ? 'past' : 'current');
  const elapsed = status === 'current' ? Math.round((today - start) / 864e5) + 1 : (status === 'past' ? days : 0);
  const daysLeft = status === 'current' ? days - elapsed + 1 : (status === 'future' ? days : 0);
  const label = days === 1 ? fmtDate(start) : `${fmtDate(start, start.getFullYear() !== end.getFullYear())} – ${fmtDate(end)}`;
  return { type, start, end, startKey, endKey, days, months, status, elapsed, daysLeft, label };
}
