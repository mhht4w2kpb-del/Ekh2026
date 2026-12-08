import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetOfTx, generalTransactions, budgetBalance, summarize, archiveByMonth } from '../public/js/budgets.mjs';

const state = () => ({
  cards: [{ id: 'mine', digits: '1111' }, { id: 'driver', digits: '2222', holder: 'علي' }],
  budgets: [
    { id: 'b_trip', name: 'سفر دبي', type: 'trip', opening: 5000, autoFrom: 2000, autoUntil: 5000 },
    { id: 'b_ali', name: 'علي السائق', type: 'person', opening: 0, cardIds: ['driver'] },
  ],
  transactions: [
    { id: 'a', kind: 'out', amount: 100, cardId: 'mine', category: 'coffee', date: '2026-12-01', createdAt: 1000 },
    { id: 'b', kind: 'out', amount: 300, cardId: 'mine', category: 'shopping', date: '2026-12-02', createdAt: 3000 },
    { id: 'c', kind: 'out', amount: 60, cardId: 'driver', category: 'car', date: '2026-12-02', createdAt: 900 },
    { id: 'd', kind: 'in', amount: 500, category: 'in_other', date: '2026-12-02', createdAt: 900, budgetId: 'b_ali' },
    { id: 'e', kind: 'out', amount: 40, cardId: 'mine', category: 'coffee', date: '2026-12-02', createdAt: 4000, budgetId: '' },
    { id: 'f', kind: 'in', amount: 9000, category: 'in_salary', date: '2026-12-02', createdAt: 3500 },
    { id: 'g', kind: 'transfer', amount: 200, date: '2026-12-02', createdAt: 3100 },
  ],
});

test('transactions land in the right inner budget', () => {
  const s = state(), of = id => budgetOfTx(s.transactions.find(t => t.id === id), s);
  assert.equal(of('a'), null);        // before the trip opened
  assert.equal(of('b'), 'b_trip');    // while the trip was open
  assert.equal(of('c'), 'b_ali');     // the driver's card
  assert.equal(of('d'), 'b_ali');     // put there by hand
  assert.equal(of('e'), null);        // taken out by hand
  assert.equal(of('f'), null);        // the salary stays general
  assert.equal(of('g'), null);        // a transfer is not spending
});

test('general budget leaves inner budgets out; balances add up', () => {
  const s = state();
  assert.deepEqual(generalTransactions(s).map(t => t.id), ['a', 'e', 'f', 'g']);
  assert.deepEqual(budgetBalance(s, 'b_trip'), { opening: 5000, added: 0, spent: 300, count: 1, left: 4700 });
  assert.deepEqual(budgetBalance(s, 'b_ali'), { opening: 0, added: 500, spent: 60, count: 2, left: 440 });
  // closing the trip keeps its purchases in it; nothing new goes in afterwards
  Object.assign(s.budgets[0], { archived: true, closedAt: 4500, autoUntil: 4500 });
  assert.equal(budgetOfTx(s.transactions[1], s), 'b_trip');
  assert.equal(budgetOfTx({ kind: 'out', amount: 9, cardId: 'mine', createdAt: 4800 }, s), null);
  Object.assign(s.budgets[1], { archived: true, closedAt: 1000 });
  assert.equal(budgetOfTx(s.transactions[2], s), 'b_ali');                                     // before closing
  assert.equal(budgetOfTx({ kind: 'out', amount: 9, cardId: 'driver', createdAt: 6000 }, s), null); // after closing
  assert.ok(!generalTransactions(s).some(t => t.id === 'b'));
});

test('summary per category and per day', () => {
  const sm = summarize(state().transactions);
  assert.equal(sm.spent, 500);
  assert.equal(sm.income, 9500);
  assert.equal(sm.byCategory.coffee, 140);
  assert.equal(sm.byDay['2026-12-02'], 400);
});

test('closed budgets are filed by month', () => {
  const s = { budgets: [
    { id: 'a', name: 'دبي', archived: true, closedAt: Date.UTC(2026, 10, 20, 12) },
    { id: 'b', name: 'أبها', archived: true, closedAt: Date.UTC(2026, 11, 3, 12) },
    { id: 'c', name: 'مفتوحة' },
  ] };
  const g = archiveByMonth(s);
  assert.deepEqual(g.map(([k, l]) => [k, l.map(b => b.id)]), [['2026-12', ['b']], ['2026-11', ['a']]]);
});

test('a card marked as not counted stays out of the general budget', async () => {
  const { generalTransactions } = await import('../public/js/budgets.mjs');
  const state = { cards: [{ id: 'a' }, { id: 'w', excluded: true }], transactions: [{ id: 1, kind: 'out', cardId: 'a' }, { id: 2, kind: 'out', cardId: 'w' }, { id: 3, kind: 'in' }] };
  assert.deepEqual(generalTransactions(state).map(t => t.id), [1, 3]);
});
