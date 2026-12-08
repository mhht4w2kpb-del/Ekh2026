import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeBalances, accountOf, transferSides } from '../public/js/accounts.mjs';

const T0 = 1_000_000;
const base = () => ({
  accounts: [
    { id: 'main', name: 'الرئيسي', type: 'bank', opening: 0.50, openingAt: T0, digits: '5521' },
    { id: 'second', name: 'الثاني', type: 'bank', opening: 1.25, openingAt: T0 },
    { id: 'stocks', name: 'محفظة الأسهم', type: 'broker', opening: 0, openingAt: T0, holdings: [{ symbol: '2222', qty: 10, avgCost: 27, price: 28.5 }] },
  ],
  cards: [{ id: 'c1', digits: '3301', accountId: 'main' }, { id: 'c2', digits: '3302', accountId: 'second' }],
  transactions: [],
});
const tx = (o, t = T0 + 1) => ({ createdAt: t, ...o });

test('opening balances, then each transaction moves its account', () => {
  const s = base();
  s.transactions.push(
    tx({ kind: 'in', amount: 9500, accountDigits: '5521' }),
    tx({ kind: 'out', amount: 24, cardId: 'c1' }),
    tx({ kind: 'out', amount: 50, cardId: 'c2' }),
    tx({ kind: 'out', amount: 999, cardId: 'c1' }, T0 - 5), // before the opening balance was typed
    tx({ kind: 'claim', amount: 2222, status: 'open' }),
  );
  const b = computeBalances(s);
  assert.equal(b.main.balance, 9476.5);
  assert.equal(b.second.balance, -48.75);
});

test('deposit into the stock portfolio moves money from bank to portfolio', () => {
  const s = base();
  s.transactions.push(tx({ kind: 'transfer', invest: 'to', amount: 1000, accountDigits: '5521' }));
  s.transactions.push(tx({ kind: 'transfer', invest: 'from', amount: 200, cardId: 'c2' }));
  const b = computeBalances(s);
  assert.equal(b.main.balance, -999.5);
  assert.equal(b.stocks.balance, 1000 - 200);
  assert.equal(b.second.balance, 201.25);
  assert.equal(b.stocks.holdingsValue, 285); assert.equal(b.stocks.holdingsCost, 270);
});

test('transfer between own accounts with two bank accounts goes to the other one', () => {
  const s = base();
  s.transactions.push(tx({ kind: 'transfer', amount: 100, cardId: 'c1' }));
  const b = computeBalances(s);
  assert.equal(b.main.balance, -99.50); assert.equal(b.second.balance, 101.25);
  s.transactions[0].toAccountId = 'stocks';
  const b2 = computeBalances(s);
  assert.equal(b2.stocks.balance, 100);
});

test('unmatched transactions fall back to the first bank account', () => {
  const s = base();
  assert.equal(accountOf({ cardId: 'zzz' }, s), 'main');
  assert.equal(accountOf({ accountId: 'second' }, s), 'second');
});

test('masked account number matches the one account ending with those digits', () => {
  const s = base();
  s.accounts[1].digits = '4401';
  assert.equal(accountOf({ accountDigits: '01' }, s), 'second');
  s.accounts[0].digits = '9901';
  assert.equal(accountOf({ accountDigits: '01' }, s), 'main', 'two matches: falls back to the main account');
});

test('a balance stated by the bank replaces the computed one', () => {
  const state = {
    accounts: [{ id: 'a1', name: 'رئيسي', type: 'bank', opening: 0.50, openingAt: 1000, digits: '5511' }],
    cards: [],
    transactions: [
      { id: 't1', kind: 'out', amount: 50, createdAt: 2000 },
      { id: 't2', kind: 'out', amount: 20, createdAt: 3000, balanceAfter: 880.1, accountDigits: '5511' },
      { id: 't3', kind: 'out', amount: 10, createdAt: 4000 },
      { id: 't4', kind: 'in', amount: 5, createdAt: 500, balanceAfter: 9999 }, // before the opening: ignored
    ],
  };
  const b = computeBalances(state).a1;
  assert.equal(b.source, 'bank');
  assert.equal(b.asOf, 3000);
  assert.equal(b.balance, 870.1);
  assert.equal(b.count, 1);
  state.accounts[0].openingAt = 5000; state.accounts[0].opening = 100; // user typed a newer figure
  assert.equal(computeBalances(state).a1.balance, 100);
});

test('savings account: transfers in and out, kept out of the spending side', () => {
  const state = {
    accounts: [
      { id: 'main', type: 'bank', opening: 3000, openingAt: 1 },
      { id: 'sav', type: 'savings', opening: 15000, openingAt: 1 },
      { id: 'brk', type: 'broker', opening: 0, openingAt: 1 },
    ],
    cards: [],
    transactions: [
      { id: 't1', kind: 'transfer', savings: 'to', amount: 1000, createdAt: 10 },
      { id: 't2', kind: 'transfer', savings: 'from', amount: 200, createdAt: 11 },
    ],
  };
  assert.deepEqual(transferSides(state.transactions[0], state), ['main', 'sav']);
  assert.deepEqual(transferSides(state.transactions[1], state), ['sav', 'main']);
  const b = computeBalances(state);
  assert.equal(b.main.balance, 2200);
  assert.equal(b.sav.balance, 15800);
});

test('e-wallet: top-up moves money from the bank to Barq, spending with Barq comes out of Barq', () => {
  const state = {
    accounts: [{ id: 'main', type: 'bank', opening: 1000, openingAt: 1, digits: '5511' }, { id: 'barq', name: 'برق', type: 'ewallet', opening: 0, openingAt: 1 }],
    cards: [],
    transactions: [
      { id: 't1', kind: 'transfer', ewallet: 'to', walletName: 'برق', amount: 200, accountDigits: '5511', createdAt: 10 },
      { id: 't2', kind: 'out', walletName: 'برق', amount: 30, createdAt: 11 },
      { id: 't3', kind: 'transfer', ewallet: 'from', walletName: 'برق', amount: 50, createdAt: 12 },
    ],
  };
  const b = computeBalances(state);
  assert.equal(b.main.balance, 850);
  assert.equal(b.barq.balance, 120);
});

test('a stated balance from an unlinked card does not overwrite the main account', () => {
  const state = { accounts: [{ id: 'main', type: 'bank', opening: 500, openingAt: 1 }], cards: [{ id: 'visa', digits: '6611' }],
    transactions: [{ id: 't', kind: 'out', amount: 20, cardId: 'visa', balanceAfter: 9000, createdAt: 5 }] };
  assert.equal(computeBalances(state).main.balance, 480);
  state.cards[0].accountId = 'main';
  assert.equal(computeBalances(state).main.balance, 9000);
});

import { findTransferPairs } from '../public/js/accounts.mjs';
test('a debit in one account and the same deposit in another are offered as one transfer', () => {
  const s = {
    accounts: [{ id: 'rajhi', name: 'الراجحي', type: 'bank', digits: '5512' }, { id: 'barq', name: 'برق', type: 'ewallet', digits: '7777' }],
    cards: [], transactions: [
      { id: 'o', kind: 'out', amount: 500, merchant: 'barq', accountDigits: '5512', createdAt: 1_000_000, date: '2026-12-04' },
      { id: 'i', kind: 'in', amount: 500, merchant: 'إيداع', accountDigits: '7777', createdAt: 1_000_000 + 60_000, date: '2026-12-04' },
      { id: 'x', kind: 'in', amount: 500, merchant: 'إيداع', accountDigits: '5512', createdAt: 1_000_000 + 60_000, date: '2026-12-04' },
    ],
  };
  const pairs = findTransferPairs(s);
  assert.equal(pairs.length, 1);
  assert.deepEqual(pairs[0].map(t => t.id), ['o', 'i']);
  s.transactions[0].pairResolved = true;
  assert.equal(findTransferPairs(s).length, 0);
});

test('a transfer that lost a small fee on the way is still offered', () => {
  const s = {
    accounts: [{ id: 'rajhi', name: 'الراجحي', type: 'bank', digits: '5512' }, { id: 'snb', name: 'الأهلي', type: 'bank', digits: '9090' }],
    cards: [], transactions: [
      { id: 'o', kind: 'out', amount: 1005.75, accountDigits: '5512', createdAt: 1_000_000, date: '2026-12-04' },
      { id: 'i', kind: 'in', amount: 1000, accountDigits: '9090', createdAt: 1_100_000, date: '2026-12-04' },
      { id: 'big', kind: 'out', amount: 300, accountDigits: '5512', createdAt: 1_000_000, date: '2026-12-04' },
      { id: 'small', kind: 'in', amount: 200, accountDigits: '9090', createdAt: 1_000_000, date: '2026-12-04' },
    ],
  };
  assert.deepEqual(findTransferPairs(s).map(p => p.map(t => t.id)), [['o', 'i']]);
});
