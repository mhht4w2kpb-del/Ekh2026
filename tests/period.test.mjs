import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeWindow } from '../public/js/period.mjs';
// the older cases check the plain salary day; the weekend shift has its own test below

const plan = (t, extra = {}) => ({ periodType: t, salaryDay: 27, weekStart: 0, yearStartMonth: 0, weekendShift: 'none', ...extra });
const now = new Date(2026, 10, 24); // 24 Nov 2026
const w = (t, o = 0, extra) => { const x = computeWindow(plan(t, extra), o, now); return [x.startKey, x.endKey, x.days, x.status]; };

test('monthly window follows salary day', () => {
  assert.deepEqual(w('monthly'), ['2026-10-27', '2026-11-26', 31, 'current']);
  assert.deepEqual(w('monthly', -1), ['2026-09-27', '2026-10-26', 30, 'past']);
  assert.deepEqual(w('monthly', 1), ['2026-11-27', '2026-12-26', 30, 'future']);
});
test('salary day 31 clamps to short months', () => {
  const x = computeWindow(plan('monthly', { salaryDay: 31 }), 0, new Date(2026, 1, 15));
  assert.equal(x.startKey, '2026-01-31'); assert.equal(x.endKey, '2026-02-27');
});
test('quarter, half, year align to the fiscal start month', () => {
  assert.deepEqual(w('quarterly'), ['2026-10-27', '2027-01-26', 92, 'current']);
  assert.deepEqual(w('semiannual'), ['2026-07-27', '2027-01-26', 184, 'current']);
  assert.deepEqual(w('annual'), ['2026-01-27', '2027-01-26', 365, 'current']);
  assert.deepEqual(w('annual', 0, { yearStartMonth: 6 }), ['2026-07-27', '2027-07-26', 365, 'current']);
});
test('weekly respects the week start day', () => {
  assert.deepEqual(w('weekly'), ['2026-11-22', '2026-11-28', 7, 'current']);
  assert.deepEqual(w('weekly', 0, { weekStart: 6 }), ['2026-11-21', '2026-11-27', 7, 'current']);
});
test('daily and custom', () => {
  assert.deepEqual(w('daily'), ['2026-11-24', '2026-11-24', 1, 'current']);
  assert.deepEqual(w('custom', 0, { customStart: '2026-12-01', customEnd: '2026-11-01' }), ['2026-11-01', '2026-12-01', 31, 'current']);
});
test('days left and months factor', () => {
  const x = computeWindow(plan('monthly'), 0, now);
  assert.equal(x.daysLeft, 3); assert.equal(x.months, 1);
  assert.ok(Math.abs(computeWindow(plan('weekly'), 0, now).months - 7 / 30.4375) < 1e-9);
});

test('salary on a Friday comes Thursday, on a Saturday comes Sunday', () => {
  const p = { periodType: 'monthly', salaryDay: 27 };
  // 27 Nov 2026 is a Friday: the salary lands Thursday 26 Nov, so the new month starts that day
  let w = computeWindow(p, 0, new Date(2026, 10, 26));
  assert.equal(w.startKey, '2026-11-26'); assert.equal(w.endKey, '2026-12-26');
  w = computeWindow(p, 0, new Date(2026, 10, 25));
  assert.equal(w.startKey, '2026-10-27'); assert.equal(w.endKey, '2026-11-25');
  // 27 Feb 2027 is a Saturday: salary Sunday 28 Feb, so 27 Feb is still the old month
  w = computeWindow(p, 0, new Date(2027, 1, 27));
  assert.equal(w.startKey, '2027-01-27'); assert.equal(w.endKey, '2027-02-27');
  w = computeWindow(p, 0, new Date(2027, 1, 28));
  assert.equal(w.startKey, '2027-02-28'); assert.equal(w.endKey, '2027-03-27');
  // switched off: the plain day
  w = computeWindow({ ...p, weekendShift: 'none' }, 0, new Date(2026, 10, 26));
  assert.equal(w.startKey, '2026-10-27');
});
