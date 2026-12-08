// Account balances (bank accounts and stock portfolios).
// Each account starts from the balance the user typed in, at the moment they typed it, or from the
// newest balance a bank message stated, whichever is later; every transaction recorded after that moves it. Nothing here is stored:
// balances are worked out from the transactions each time.

// bank: day-to-day money the budget runs on. savings: counted in wealth, never in the daily/weekly/monthly budget.
export const ACCOUNT_TYPES = { bank: 'حساب بنكي', ewallet: 'محفظة إلكترونية', savings: 'حساب ادخار', broker: 'محفظة أسهم' };
export const SPENDING_TYPES = ['bank', 'ewallet'];

/** The user's e-wallet account (برق، STC Pay...) a message names; with one e-wallet account, that one. */
export function ewalletAccount(state, name) {
  const list = (state.accounts || []).filter(a => a.type === 'ewallet' && !a.archived);
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');
  if (name) { const hit = list.find(a => norm(a.name).includes(norm(name)) || norm(name).includes(norm(a.name))); if (hit) return hit.id; }
  return list.length === 1 ? list[0].id : null;
}

export function defaultAccountId(state, type = 'bank') {
  const a = (state.accounts || []).find(x => x.type === type && !x.archived);
  return a ? a.id : null;
}

/** Which account a transaction's money came from (or went into, for deposits). */
export function accountOf(tx, state) {
  const accounts = state.accounts || [];
  if (tx.accountId && accounts.some(a => a.id === tx.accountId)) return tx.accountId;
  // paid with the e-wallet itself (Barq card at a shop): the money left the e-wallet
  if (tx.walletName && tx.kind !== 'transfer') { const w = ewalletAccount(state, tx.walletName); if (w) return w; }
  if (tx.accountDigits) {
    // masked numbers give only the last 2-4 digits: match when exactly one account ends with them
    const hits = accounts.filter(a => !a.archived && a.digits && String(a.digits).endsWith(tx.accountDigits));
    if (hits.length === 1) return hits[0].id;
  }
  const card = (state.cards || []).find(c => c.id === tx.cardId);
  if (card?.accountId && accounts.some(a => a.id === card.accountId)) return card.accountId;
  return defaultAccountId(state, 'bank');
}

/** For transfers: [fromAccountId, toAccountId]. Either side can be null when it is not one of the user's accounts. */
export function transferSides(tx, state) {
  const own = accountOf(tx, state);
  const accounts = (state.accounts || []).filter(a => !a.archived);
  const broker = tx.toAccountId && accounts.some(a => a.id === tx.toAccountId && a.type === 'broker') ? tx.toAccountId : defaultAccountId(state, 'broker');
  const saving = tx.toAccountId && accounts.some(a => a.id === tx.toAccountId && a.type === 'savings') ? tx.toAccountId : defaultAccountId(state, 'savings');
  // money lent to someone outside: leaves the account, goes nowhere of the user's
  if (tx.external) return [own, null];
  if (tx.ewallet) {
    const w = tx.toAccountId && accounts.some(a => a.id === tx.toAccountId && a.type === 'ewallet') ? tx.toAccountId : ewalletAccount(state, tx.walletName);
    const bank = own === w ? defaultAccountId(state, 'bank') : own;
    return tx.ewallet === 'from' ? [tx.fromAccountId || w, bank] : [bank, w];
  }
  if (tx.savings === 'from') return [tx.fromAccountId || saving, own === saving ? defaultAccountId(state, 'bank') : own];
  if (tx.savings === 'to') return [own === saving ? defaultAccountId(state, 'bank') : own, tx.toAccountId || saving];
  if (tx.invest === 'from') return [tx.fromAccountId || broker, own];
  if (tx.invest === 'to') return [own, tx.toAccountId || broker];
  let to = tx.toAccountId || null;
  if (!to) {
    const others = accounts.filter(a => (a.type === 'bank' || a.type === 'savings' || a.type === 'ewallet') && a.id !== own);
    if (others.length === 1) to = others[0].id; // two bank accounts: the other one
  }
  return [own, to];
}

export function computeBalances(state) {
  const out = {};
  const start = {};
  for (const a of state.accounts || []) {
    out[a.id] = { id: a.id, balance: Number(a.opening) || 0, in: 0, out: 0, moved: 0, count: 0, holdingsValue: 0, holdingsCost: 0,
      source: 'opening', asOf: Number(a.openingAt) || 0 };
    start[a.id] = Number(a.openingAt) || 0;
  }
  // The bank's own figure wins: the newest message that states the balance resets the account to it,
  // and only what happened after that message is added on top.
  for (const tx of state.transactions || []) {
    if (tx.kind === 'claim' || !Number.isFinite(tx.balanceAfter)) continue;
    // only when we know whose balance it is: a credit card's "رصيد" is its limit, not money in the main account
    const acc = accountOf(tx, state);
    const card = (state.cards || []).find(c => c.id === tx.cardId);
    const known = tx.accountId || (tx.accountDigits && acc !== defaultAccountId(state, 'bank')) || (tx.accountDigits && (state.accounts || []).some(a => a.id === acc && a.digits && String(a.digits).endsWith(tx.accountDigits)))
      || (card?.accountId === acc) || (tx.walletName && tx.kind !== 'transfer');
    const at = tx.createdAt || 0;
    if (!known || !acc || !out[acc] || at <= start[acc]) continue;
    start[acc] = at;
    Object.assign(out[acc], { balance: Number(tx.balanceAfter), source: 'bank', asOf: at });
  }
  const after = (acc, tx) => acc && out[acc] && (tx.createdAt || 0) > start[acc];
  for (const tx of state.transactions || []) {
    if (tx.kind === 'claim' || tx.noAccount) continue;
    const amt = Number(tx.amount) || 0;
    if (tx.kind === 'transfer') {
      const [from, to] = transferSides(tx, state);
      if (from === to) continue;
      if (after(from, tx)) { out[from].balance -= amt; out[from].moved -= amt; out[from].count++; }
      if (after(to, tx)) { out[to].balance += amt; out[to].moved += amt; out[to].count++; }
      continue;
    }
    const acc = accountOf(tx, state);
    if (!after(acc, tx)) continue;
    if (tx.kind === 'in') { out[acc].balance += amt; out[acc].in += amt; }
    else { out[acc].balance -= amt; out[acc].out += amt; }
    out[acc].count++;
  }
  for (const a of state.accounts || []) {
    for (const h of a.holdings || []) {
      const qty = Number(h.qty) || 0;
      out[a.id].holdingsValue += qty * (Number(h.price) || Number(h.avgCost) || 0);
      out[a.id].holdingsCost += qty * (Number(h.avgCost) || 0);
    }
  }
  const r2 = n => Math.round(n * 100) / 100;
  for (const v of Object.values(out)) for (const k of ['balance', 'in', 'out', 'moved', 'holdingsValue', 'holdingsCost']) v[k] = r2(v[k]);
  return out;
}

/**
 * Money moved between the user's own accounts shows up twice: a debit (transfer, or a "purchase" at the
 * wallet) in the first account and a deposit in the second. Returns [[outTx, inTx], ...] for pairs that
 * look like that: same amount (or a little less arriving: a fee), different own accounts, close in
 * time, not answered before.
 */
export function findTransferPairs(state, { maxMinutes = 180 } = {}) {
  const txs = (state.transactions || []).filter(t => !t.pairResolved && !t.obligationId);
  const outs = txs.filter(t => t.kind === 'out' || (t.kind === 'transfer' && !t.toAccountConfirmed));
  const ins = txs.filter(t => t.kind === 'in' && t.category !== 'in_salary' && t.category !== 'in_dividend');
  const used = new Set(), pairs = [];
  const near = (a, b) => (a.createdAt && b.createdAt)
    ? Math.abs(a.createdAt - b.createdAt) <= maxMinutes * 60000
    : a.date && b.date && Math.abs(Date.parse(a.date) - Date.parse(b.date)) <= 864e5;
  for (const o of outs) {
    const from = accountOf(o, state);
    // the same amount, or a little less arriving (the bank or the wallet kept a fee)
    const oa = Number(o.amount) || 0;
    const fee = i => oa - (Number(i.amount) || 0);
    const cands = ins.filter(i => !used.has(i.id) && fee(i) >= -0.01 && fee(i) <= Math.max(10, oa * 0.02) && near(o, i))
      .sort((a, b) => fee(a) - fee(b));
    const hit = cands.find(i => { const to = accountOf(i, state); return to && from && to !== from; });
    if (hit) { used.add(hit.id); pairs.push([o, hit]); }
  }
  return pairs;
}
