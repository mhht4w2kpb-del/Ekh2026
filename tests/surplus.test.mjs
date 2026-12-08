import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDailySurplus } from '../public/js/surplus.mjs';

const plan = { dailyLimit: 65, weeklyLimit: 300, salaryDay: 27, weekStart: 0, periodType: 'quarterly' };
const now = new Date(2026, 10, 24, 15); // 24 Nov 2026, cycle 27 Oct – 26 Nov
const tx = (date, amount, bucket = 'daily', kind = 'out') => ({ date, amount, bucket, kind });
const run = (transactions, extra = {}) => computeDailySurplus({ plan, transactions, ...extra }, now);

test('new user: nothing is rolled for days before the first recorded transaction', () => {
  assert.equal(run([]).balance, 0);
  const r1 = run([tx('2026-11-24', 10)]);
  assert.equal(r1.balance, 0); assert.equal(r1.yesterday, null);
  const r2 = run([tx('2026-11-22', 40)]);
  assert.equal(r2.balance, 25 + 65); assert.equal(r2.fromKey, '2026-11-22');
});

test('no spending since the cycle start: every finished day rolls 65 in', () => {
  const r = run([tx('2026-10-27', 0)]);
  assert.equal(r.days.length, 28); // 27 Oct .. 23 Nov
  assert.equal(r.balance, 65 * 28);
  assert.equal(r.yesterday.date, '2026-11-23');
  assert.equal(r.cycle.startKey, '2026-10-27', 'always the monthly cycle, whatever view is shown');
});

test('surplus and overspend days net out; today is not rolled yet', () => {
  const days = [];
  for (let d = 27; d <= 31; d++) days.push(tx(`2026-10-${d}`, 65));
  for (let d = 1; d <= 23; d++) days.push(tx(`2026-11-${String(d).padStart(2, '0')}`, 65));
  days.push(tx('2026-11-21', -0)); // no-op
  days.push(tx('2026-11-22', -25)); // spent 40 on the 22nd
  days.push(tx('2026-11-23', 30));  // spent 95 on the 23rd
  days.push(tx('2026-11-24', 200)); // today
  const r = run(days);
  assert.equal(r.earned, 25); assert.equal(r.coveredDaily, 30); assert.equal(r.balance, -5);
  assert.equal(r.yesterday.surplus, -30);
  assert.equal(r.today.spent, 200); assert.equal(r.today.leftWithPot, -135); assert.equal(r.today.overBeyondPot, 135);
});

test('weekly overspend is its own deficit, apart from the daily surplus', () => {
  const r = run([tx('2026-10-27', 0), tx('2026-11-23', 380, 'weekly')]); // week of 22 Nov: 380 against 300
  assert.equal(r.coveredWeekly, 80); assert.equal(r.weeklyDeficit, 80);
  assert.equal(r.balance, 65 * 28);
  assert.equal(r.week.allowance, 300); assert.equal(r.week.spent, 380); assert.equal(r.week.left, -80);
});

test('pot lets today go over 65', () => {
  const r = run([tx('2026-10-27', 0), tx('2026-11-24', 90)]);
  assert.equal(r.today.left, -25); assert.equal(r.today.overBeyondPot, 0);
  assert.equal(r.today.leftWithPot, 65 * 28 - 25);
});

test('other buckets, deposits and other cycles are ignored; manual rollovers not double counted', () => {
  const r = run([tx('2026-10-27', 0), tx('2026-11-20', 500, 'shopping'), tx('2026-11-20', 1000, null, 'in'), tx('2026-10-28', 500, 'daily', 'claim')], { rolloverDates: ['2026-11-01'] });
  assert.equal(r.balance, 65 * 27);
});
