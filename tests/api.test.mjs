// Runs the real Netlify functions against an in-memory Postgres with the real migrations.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { NetlifyDB } from '@netlify/database-dev';

let pg, setup, sync, inbox, siri, merchants;
const KEY = 'sb_' + 'a'.repeat(40), RECOVERY = 'rc_' + 'b'.repeat(40);
const req = (path, { method = 'GET', key, body, headers = {} } = {}) => new Request('https://x.test' + path, {
  method,
  headers: { ...(key ? { 'x-budget-key': key } : {}), ...(body !== undefined && typeof body !== 'string' ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const call = async (fn, r, ctx = {}) => { const res = await fn(r, { params: {}, ...ctx }); return { status: res.status, body: await res.json() }; };

before(async () => {
  pg = new NetlifyDB();
  process.env.NETLIFY_DB_URL = await pg.start();
  await pg.applyMigrations(new URL('../netlify/database/migrations', import.meta.url).pathname);
  setup = (await import('../netlify/functions/setup.mts')).default;
  sync = (await import('../netlify/functions/sync.mts')).default;
  inbox = (await import('../netlify/functions/inbox.mts')).default;
  siri = (await import('../netlify/functions/siri.mts')).default;
  merchants = (await import('../netlify/functions/merchants.mts')).default;
});
after(async () => {
  const { db } = await import('../netlify/lib/auth.mts');
  await db().pool?.end?.().catch(() => {});
  await pg?.stop();
});

let inboxToken;

test('claim once, then locked', async () => {
  assert.deepEqual((await call(setup, req('/api/setup'))).body, { claimed: false, owner: false, hasInbox: false, hasSiri: false });
  assert.equal((await call(setup, req('/api/setup', { method: 'POST', body: { action: 'claim', key: KEY, recovery: RECOVERY } }))).status, 200);
  const again = await call(setup, req('/api/setup', { method: 'POST', body: { action: 'claim', key: 'sb_' + 'c'.repeat(40), recovery: RECOVERY } }));
  assert.equal(again.status, 409);
  assert.equal((await call(setup, req('/api/setup', { key: KEY }))).body.owner, true);
  assert.equal((await call(setup, req('/api/setup', { key: 'sb_' + 'z'.repeat(40) }))).body.owner, false);
});

test('inbox token needs the owner key', async () => {
  assert.equal((await call(setup, req('/api/setup', { method: 'POST', body: { action: 'inbox-token' } }))).status, 401);
  const r = await call(setup, req('/api/setup', { method: 'POST', key: KEY, body: { action: 'inbox-token' } }));
  assert.equal(r.status, 200); inboxToken = r.body.token;
  assert.ok(inboxToken.startsWith('in_'));
});

test('settings sync and server-side parsing uses saved cards', async () => {
  const r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0, settings: { data: { cards: [{ id: 'c9', digits: '7777' }] }, updatedAt: 1000 } } }));
  assert.equal(r.status, 200); assert.equal(r.body.settings.data.cards[0].id, 'c9');
});

test('inbox: add, duplicate, ignore, pending, bad token', async () => {
  const send = (text, token = inboxToken, raw = false) => call(inbox, req('/api/inbox/' + token, { method: 'POST', body: raw ? text : { text } }), { params: { token } });
  const a = await send('شراء عبر Apple Pay بمبلغ 24.00 SAR لدى DUNKIN DONUTS بطاقة *7777 الساعة 08:15');
  assert.equal(a.body.status, 'added'); assert.match(a.body.message, /24\.00/);
  assert.match(a.body.message, /(باقي لك اليوم|صرفك اليوم|تجاوزت حد اليوم)/, 'the shortcut reply tells how the day stands');
  assert.equal((await send('شراء عبر Apple Pay بمبلغ 24.00 SAR لدى DUNKIN DONUTS بطاقة *7777 الساعة 08:15')).body.status, 'duplicate');
  assert.equal((await send('هلا والله، وش الأخبار؟')).body.status, 'ignored');
  assert.equal((await send('رمز التحقق 5521 لعملية بمبلغ 20 SAR')).body.status, 'ignored');
  assert.equal((await send('عملية على بطاقتك SAR من شخص 12')).body.status, 'pending');
  assert.equal((await send('حوالة واردة مبلغ 500 SAR من سعد', inboxToken, true)).body.status, 'added');
  assert.equal((await send('شراء بمبلغ 5 SAR', 'in_' + 'f'.repeat(48))).status, 401);
});

test('sync returns inbox transactions with the card matched, and pending messages', async () => {
  const r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  const txs = r.body.txs.filter(t => !t.deleted);
  assert.equal(txs.length, 2);
  const coffee = txs.find(t => t.data.merchant === 'دانكن');
  assert.equal(coffee.data.cardId, 'c9'); assert.equal(coffee.data.hour, 8); assert.equal(coffee.data.kind, 'out');
  assert.equal(txs.find(t => t.data.kind === 'in').data.amount, 500);
  assert.equal(r.body.pending.length, 1);
  assert.ok(r.body.cursor > 0);
  const dropped = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: r.body.cursor, dropPending: [r.body.pending[0].id] } }));
  assert.equal(dropped.body.pending.length, 0);
  assert.equal(dropped.body.txs.length, 0, 'nothing new since cursor');
});

test('newest edit wins; older edit from another device is ignored; deletes propagate', async () => {
  const id = 'tx_manual_1';
  const put = (data, updatedAt, deleted = false) => call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0, txs: [{ id, data, updatedAt, deleted }] } }));
  await put({ id, kind: 'out', amount: 10, merchant: 'A', date: '2026-11-24' }, 2000);
  await put({ id, kind: 'out', amount: 99, merchant: 'B', date: '2026-11-24' }, 1500);
  let r = await put({ id, kind: 'out', amount: 15, merchant: 'C', date: '2026-11-24' }, 3000);
  assert.equal(r.body.txs.find(t => t.id === id).data.amount, 15);
  r = await put(null, 4000, true);
  const row = r.body.txs.find(t => t.id === id);
  assert.equal(row.deleted, true); assert.equal(row.data, null);
});

test('a pasted copy of an SMS already received is dropped', async () => {
  const first = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  const fp = first.body.txs.find(t => t.data?.merchant === 'دانكن').data.fp;
  const r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0, txs: [{ id: 'tx_paste_1', data: { id: 'tx_paste_1', fp, amount: 24 }, updatedAt: 5000 }] } }));
  assert.deepEqual(r.body.dropped, ['tx_paste_1']);
});

test('on-device model reading: pending message becomes a transaction; skip and junk handled', async () => {
  const send = body => call(inbox, req('/api/inbox/' + inboxToken, { method: 'POST', body }), { params: { token: inboxToken } });
  const text = 'عملية غريبة على بطاقتك SAR من متجر الورد 75';
  assert.equal((await send({ text })).body.status, 'pending');
  const bad = await send({ text, ai: 'sorry I cannot' });
  assert.equal(bad.body.status, 'pending', 'unusable model reply keeps it pending');
  const good = await send({ text, ai: '```json\n{"kind":"out","amount":"٧٥","merchant":"متجر الورد","category":"shopping","date":"2026-11-20"}\n```' });
  assert.equal(good.body.status, 'added'); assert.match(good.body.message, /75\.00/);
  const r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  const t = r.body.txs.find(x => x.data?.merchant === 'متجر الورد');
  assert.equal(t.data.source, 'ai_device'); assert.equal(t.data.date, '2026-11-20');
  assert.ok(!r.body.pending.some(p => p.text === text), 'pending cleared');
  const skip = await send({ text: 'إعلان: SAR 99 خصم الجمعة البيضاء', ai: '{"skip":true}' });
  assert.equal(skip.body.status, 'ignored');
  const over = await send({ text: 'شي على بطاقتك SAR غريب 1', ai: '{"kind":"out","amount":99999999,"merchant":"x"}' });
  assert.equal(over.body.status, 'pending', 'absurd amount rejected');
});

test('siri: token required, summary has data + prompt, budgets preview then apply', async () => {
  const s = (action, opts = {}, token) => call(siri, req(`/api/siri/${token}/${action}${opts.q || ''}`, { method: opts.method || 'GET', body: opts.body }), { params: { token, action } });
  assert.equal((await s('summary', {}, 'si_' + 'z'.repeat(48))).status, 401);
  const tok = (await call(setup, req('/api/setup', { method: 'POST', key: KEY, body: { action: 'siri-token' } }))).body.token;
  assert.ok(tok.startsWith('si_'));
  const sum = await s('summary', {}, tok);
  assert.equal(sum.status, 200); assert.match(sum.body.message, /صرفت/);
  const data = JSON.parse(sum.body.prompt.slice(sum.body.prompt.indexOf('DATA:') + 5));
  assert.ok(Array.isArray(data.categories) && data.categories.some(c => c.key === 'coffee'));
  const reply = 'Here you go: {"limits":{"coffee":300,"delivery":700,"unknown_key":5,"shopping":-4},"daily_allowance":60,"weekly_allowance":250,"notes":"خفضنا المقاهي"}';
  const prev = await s('budgets', { method: 'POST', body: { ai: reply } }, tok);
  assert.equal(prev.body.status, 'preview'); assert.match(prev.body.message, /المقاهي: 450 ← 300/); assert.doesNotMatch(prev.body.message, /unknown/);
  let r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  assert.equal(r.body.settings.data.categoryBudgets?.coffee?.limit ?? 450, 450, 'preview changes nothing');
  const ap = await s('budgets', { method: 'POST', body: { ai: reply }, q: '?apply=1' }, tok);
  assert.equal(ap.body.status, 'applied');
  r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  assert.equal(r.body.settings.data.categoryBudgets.coffee.limit, 300);
  assert.equal(r.body.settings.data.categoryBudgets.shopping.limit, 600, 'negative value ignored');
  assert.equal(r.body.settings.data.plan.dailyLimit, 60);
  assert.equal(r.body.settings.data.cards[0].id, 'c9', 'other settings kept');
  assert.equal((await s('budgets', { method: 'POST', body: { ai: 'no json here' } }, tok)).status, 422);
});

test('claims: saved, reminder updates, payment settles, not counted as spending', async () => {
  const send = text => call(inbox, req('/api/inbox/' + inboxToken, { method: 'POST', body: { text } }), { params: { token: inboxToken } });
  const bill = 'نود تذكيرك لسداد المبالغ المستحقة 279.00 ريال لزين، علماً أن تاريخ استحقاق فاتورتك هو: 17/11/2026 رقم الحساب (1111111111)';
  const a = await send(bill);
  assert.equal(a.body.status, 'claim'); assert.match(a.body.message, /زين 279\.00/); assert.match(a.body.message, /2026-11-17/);
  const b = await send(bill + ' ');
  assert.equal(b.body.status, 'claim_updated');
  let r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  const claims = r.body.txs.filter(t => t.data?.kind === 'claim');
  assert.equal(claims.length, 1); assert.equal(claims[0].data.reminders, 2); assert.equal(claims[0].data.status, 'open');
  const pay = await send('شراء عبر Apple Pay بمبلغ 279.00 SAR لدى ZAIN KSA بطاقة *7777');
  assert.equal(pay.body.status, 'added'); assert.match(pay.body.message, /سُددت مطالبة زين/);
  r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  assert.equal(r.body.txs.find(t => t.data?.kind === 'claim').data.status, 'paid');
  assert.equal((await send(bill)).body.status, 'duplicate', 'late reminder after payment is ignored');
});

test('same amount from Wallet and the bank SMS within minutes is flagged, never merged on its own', async () => {
  const send = text => call(inbox, req('/api/inbox/' + inboxToken, { method: 'POST', body: { text } }), { params: { token: inboxToken } });
  const wallet = await send('Apple Pay\nSTEAMGAMES.COM\nSAR 360.00 بطاقة مدى');
  assert.equal(wallet.body.status, 'added');
  const sms = await send('شراء انترنت\nبطاقة:7711;مدى-ابل باي\nمن:5511\nمبلغ:SAR 360\nلدى:STEAMGAMES.COM\nرصيد:1200.50 SAR');
  assert.equal(sms.body.status, 'added'); assert.match(sms.body.message, /أكّدها في التطبيق/);
  const r = await call(sync, req('/api/sync', { method: 'POST', key: KEY, body: { cursor: 0 } }));
  const steam = r.body.txs.filter(t => t.data?.amount === 360 && !t.deleted).map(t => t.data);
  assert.equal(steam.length, 2, 'both kept: the owner decides');
  const flagged = steam.find(t => t.possibleDupOf);
  assert.ok(flagged && steam.some(t => t.id === flagged.possibleDupOf));
  // same channel, same amount: two real purchases, no flag
  await send('شراء\nبطاقة:7711;مدى\nمن:5511\nمبلغ:SAR 15\nلدى:DUNKIN');
  const second = await send('شراء\nبطاقة:7711;مدى\nمن:5511\nمبلغ:SAR 15\nلدى:DUNKIN\n10:31');
  assert.doesNotMatch(second.body.message, /أكّدها/);
});

test('shared shop categories: anyone shares names only, the owner reviews, approved ones are public', async () => {
  const share = body => call(merchants, req('/api/merchants', { method: 'POST', body }));
  const r = await share({ items: [{ name: 'ABDULLAH ALQAHTANI EST', category: 'car' }, { name: 'X', category: 'car' }, { name: 'مطعم', category: 'nonsense' }, { name: '<script>', category: 'coffee' }] });
  assert.equal(r.status, 200); assert.equal(r.body.saved, 2);
  await share({ items: [{ name: 'ABDULLAH ALQAHTANI EST', category: 'car' }] });   // second person, same answer
  assert.equal((await call(merchants, req('/api/merchants?review=1'))).status, 401, 'review is owner only');
  const pending = (await call(merchants, req('/api/merchants?review=1', { key: KEY }))).body.items;
  const ab = pending.find(i => i.category === 'car' && /abdullah/.test(i.norm));
  assert.equal(ab.votes, 2);
  assert.equal((await call(merchants, req('/api/merchants'))).body.items.length, 0, 'nothing public before approval');
  assert.equal((await call(merchants, req('/api/merchants', { method: 'POST', body: { action: 'approve', norm: ab.norm, category: 'car' } }))).status, 401);
  await call(merchants, req('/api/merchants', { method: 'POST', key: KEY, body: { action: 'approve', norm: ab.norm, category: 'car' } }));
  const pub = await call(merchants, req('/api/merchants'));
  assert.deepEqual(pub.body.items.map(i => [i.norm, i.category]), [[ab.norm, 'car']]);
});

test('sync rejects a wrong key', async () => {
  assert.equal((await call(sync, req('/api/sync', { method: 'POST', key: 'sb_' + 'q'.repeat(40), body: { cursor: 0 } }))).status, 401);
});

test('recovery code replaces a lost key; wipe unclaims', async () => {
  const NEW = 'sb_' + 'n'.repeat(40);
  assert.equal((await call(setup, req('/api/setup', { method: 'POST', body: { action: 'recover', recovery: 'rc_' + 'x'.repeat(40), newKey: NEW } }))).status, 401);
  assert.equal((await call(setup, req('/api/setup', { method: 'POST', body: { action: 'recover', recovery: RECOVERY, newKey: NEW } }))).status, 200);
  assert.equal((await call(setup, req('/api/setup', { key: KEY }))).body.owner, false);
  assert.equal((await call(setup, req('/api/setup', { key: NEW }))).body.owner, true);
  assert.equal((await call(setup, req('/api/setup', { method: 'POST', key: NEW, body: { action: 'wipe' } }))).status, 200);
  assert.equal((await call(setup, req('/api/setup'))).body.claimed, false);
});
