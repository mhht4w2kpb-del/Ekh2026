import test from 'node:test';
import assert from 'node:assert/strict';
import { catStyle, dayLine, clock, creditStatus, sameTimeChange, groupBy, greeting, txHour, periodReport, loansSummary } from '../public/js/lux.mjs';

test('category style from key or label', () => {
  assert.equal(catStyle('coffee', 'المقاهي').icon, 'coffee');
  assert.equal(catStyle('x1', 'بقالة').icon, 'shopping-cart');
  assert.equal(catStyle('delivery', 'التوصيل والمطاعم').icon, 'utensils');
  assert.equal(catStyle('zzz', 'شي ثاني').icon, 'circle-dot');
});

test('day line orders today by time and skips other days', () => {
  const at = (h, m) => new Date(2026, 11, 4, h, m).getTime();
  const line = dayLine([
    { id: 'a', kind: 'out', date: '2026-12-04', amount: 24.5, merchant: 'ستاربكس', createdAt: at(9, 54) },
    { id: 'b', kind: 'out', date: '2026-12-04', amount: 19.5, hour: 7 },
    { id: 'c', kind: 'out', date: '2026-12-03', amount: 10, hour: 8 },
    { id: 'd', kind: 'in', date: '2026-12-04', amount: 100, hour: 8 },
  ], '2026-12-04');
  assert.deepEqual(line.map(x => x.id), ['b', 'a']);
  assert.equal(clock(line[1].hour), '9:54 ص');
  assert.equal(clock(13.5), '1:30 م');
  assert.equal(txHour({ hour: 22 }, '2026-12-04'), 22.5);
});

test('credit statement: what is due, what goes to the next one, and paying it', () => {
  const card = { id: 'v', credit: { limit: 10000, statementDay: 5, dueDay: 25 } };
  const txs = [
    { kind: 'out', date: '2026-11-03', amount: 500 },   // older statement
    { kind: 'out', date: '2026-11-10', amount: 1000 },  // this statement (6 Nov .. 5 Dec)
    { kind: 'out', date: '2026-12-05', amount: 250 },
    { kind: 'in', date: '2026-11-20', amount: 100 },    // refund on the card
    { kind: 'out', date: '2026-12-07', amount: 80 },    // next statement
  ];
  let s = creditStatus(card, txs, '2026-12-07');
  assert.equal(s.closeKey, '2026-12-05');
  assert.equal(s.dueKey, '2026-12-25');
  assert.equal(s.daysToDue, 18);
  assert.equal(s.statement, 1150);
  assert.equal(s.next, 80);
  assert.equal(s.available, 10000 - 1150 - 80);
  card.credit.paid = { '2026-12-05': 1150 };
  s = creditStatus(card, txs, '2026-12-07');
  assert.equal(s.owed, 0);
  assert.equal(s.available, 10000 - 80);
  // before the statement day it is still last month's statement
  s = creditStatus(card, txs, '2026-12-04');
  assert.equal(s.closeKey, '2026-11-05');
  assert.equal(s.dueKey, '2026-11-25');
});

test('same-time change and grouping', () => {
  assert.equal(sameTimeChange(79, 160), -51);
  assert.equal(sameTimeChange(10, 0), null);
  const g = groupBy([{ merchant: 'بارنز', amount: 14.5 }, { merchant: 'بارنز', amount: 15.5 }, { merchant: 'كوفي دوز', amount: 19.5 }], t => t.merchant);
  assert.deepEqual(g.map(x => [x.key, x.total, x.count]), [['بارنز', 30, 2], ['كوفي دوز', 19.5, 1]]);
  assert.equal(greeting(9), 'صباح الخير');
  assert.equal(greeting(20), 'مساء الخير');
});

test('a statement due before the card was set up counts as paid', () => {
  const card = { credit: { limit: 5000, statementDay: 5, dueDay: 25, since: '2026-12-04' } };
  const s = creditStatus(card, [{ kind: 'out', date: '2026-10-20', amount: 300 }, { kind: 'out', date: '2026-12-01', amount: 40 }], '2026-12-04');
  assert.equal(s.statement, 300);
  assert.equal(s.owed, 0);
  assert.equal(s.next, 40);
});

test('period report: spent, income without loans, categories, buckets, biggest, change', () => {
  const txs = [
    { kind: 'out', date: '2026-12-04', amount: 50, category: 'coffee', bucket: 'daily' },
    { kind: 'out', date: '2026-12-03', amount: 150, category: 'groceries', bucket: 'weekly' },
    { kind: 'out', date: '2026-11-27', amount: 100, category: 'coffee', bucket: 'daily' },
    { kind: 'in', date: '2026-12-02', amount: 500, category: 'in_other' },
    { kind: 'in', date: '2026-12-02', amount: 300, category: 'in_loan' },
  ];
  const r = periodReport(txs, '2026-11-28', '2026-12-04', '2026-11-21', '2026-11-27');
  assert.equal(r.spent, 200); assert.equal(r.before, 100); assert.equal(r.change, 100);
  assert.equal(r.income, 500); assert.equal(r.days, 7); assert.equal(r.count, 2);
  assert.deepEqual(r.byCat.map(g => g.key), ['groceries', 'coffee']);
  assert.deepEqual(r.byBucket.map(g => g.key), ['weekly', 'daily']);
  assert.equal(r.biggest.amount, 150);
});

test('loans: what people owe you and what you owe, closed ones left out', () => {
  const s = loansSummary([
    { id: 'a', type: 'lent', target: 300, paid: 100 },
    { id: 'b', type: 'debt', target: 2450, paid: 0 },
    { id: 'c', type: 'lent', target: 200, paid: 200 },
    { id: 'd', type: 'travel', target: 5000, paid: 0 },
  ]);
  assert.equal(s.lentTotal, 200); assert.equal(s.oweTotal, 2450);
  assert.deepEqual(s.lent.map(x => x.g.id), ['a']); assert.equal(s.closed, 1);
});
