import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast, dailyPace, unusual, isBigPurchase, priceChanges, bnplUnplanned, bnplStatus, bnplMatch, zakat, nextHijri, seasonPlan, weekSummary, matchRefunds } from '../public/js/smart.mjs';
import { detectSubscriptions, subKey } from '../public/js/subscriptions.mjs';

const out = (amount, date, extra = {}) => ({ kind: 'out', amount, date, category: 'coffee', bucket: 'daily', ...extra });

test('forecast: balance until payday, with what falls due and the daily pace', () => {
  const f = forecast({ balance: 3000, today: '2026-12-04', payday: '2026-12-27', perDay: 50, due: [
    { date: '2026-12-10', amount: 2500, name: 'الإيجار' }, { date: '2026-12-28', amount: 999, name: 'بعد الراتب' }] });
  assert.equal(f.days, 23);
  assert.equal(f.dueTotal, 2500);
  assert.equal(f.end, 3000 - 2500 - 50 * 22.5);
  assert.deepEqual(f.short, { date: '2026-12-14', name: 'الصرف اليومي' });
  assert.ok(f.low < 0);
  const ok = forecast({ balance: 9000, today: '2026-12-04', payday: '2026-12-27', perDay: 50, due: [{ date: '2026-12-10', amount: 2500, name: 'الإيجار' }] });
  assert.equal(ok.short, null);
});

test('daily pace leaves out obligations and caps a one-off', () => {
  const outs = [out(30, '2026-12-01'), out(30, '2026-12-02'), out(2500, '2026-12-03', { obligationId: 'ob1' }), out(4000, '2026-12-03')];
  assert.equal(dailyPace(outs, '2026-12-04', 30), Math.round((60 + 300) / 30 * 100) / 100);
});

test('unusual spending: a category far above its usual week, and a purchase far above the usual', () => {
  const outs = [];
  for (let w = 1; w <= 8; w++) outs.push(out(100, `2026-${w < 5 ? '10' : '11'}-${String(w * 3).padStart(2, '0')}`, { category: 'delivery' }));
  for (let i = 0; i < 10; i++) outs.push(out(25, `2026-11-${String(10 + i).padStart(2, '0')}`));
  outs.push(out(180, '2026-12-01', { category: 'delivery' }), out(170, '2026-12-03', { category: 'delivery' }));
  outs.push(out(1200, '2026-12-04', { category: 'shopping', merchant: 'اكسترا' }));
  const a = unusual(outs, '2026-12-04');
  const cat = a.find(x => x.type === 'category' && x.key === 'delivery');
  assert.ok(cat && cat.amount === 350, JSON.stringify(a));
  assert.ok(a.some(x => x.type === 'big' && x.amount === 1200));
  assert.equal(isBigPurchase(1200, Array(12).fill(25)), true);
  assert.equal(isBigPurchase(120, Array(12).fill(25)), false);
});

test('a subscription that got dearer is flagged', () => {
  const txs = [out(45, '2026-10-01', { merchant: 'Netflix' }), out(55, '2026-11-01', { merchant: 'Netflix' }), out(6.99, '2026-10-30', { merchant: 'Google One' }), out(6.99, '2026-11-30', { merchant: 'Google One' })];
  const subs = detectSubscriptions(txs, '2026-12-04');
  const ch = priceChanges(txs, subs, subKey);
  assert.deepEqual(ch.map(c => [c.name, c.from, c.to, c.pct]), [['Netflix', 45, 55, 22]]);
});

test('Tabby/Tamara: payments become a plan, later ones count toward it', () => {
  const t1 = out(150, '2026-11-05', { id: 't1', merchant: 'تابي', category: 'bnpl' });
  const t2 = out(150, '2026-12-05', { id: 't2', merchant: 'Tabby', category: 'bnpl' });
  assert.deepEqual(bnplUnplanned([t1, out(9, '2026-11-05', { id: 'x' })], []).map(t => t.id), ['t1']);
  const plan = { id: 'p1', provider: 'تابي', instalment: 150, count: 4, start: '2026-11-05', txIds: ['t1'] };
  let s = bnplStatus(plan, '2026-12-01');
  assert.deepEqual([s.paid, s.left, s.leftAmount, s.next, s.late], [1, 3, 450, '2026-12-05', false]);
  assert.equal(bnplMatch([plan], t2, '2026-12-05'), plan);
  assert.equal(bnplMatch([plan], { ...t2, merchant: 'تمارا' }, '2026-12-05'), null);
  plan.txIds.push('t2', 'a', 'b');
  s = bnplStatus(plan, '2027-03-01');
  assert.equal(s.done, true);
  assert.equal(bnplUnplanned([t1, t2], [plan]).length, 0);
});

test('zakat: 2.5% above the nisab, on the lunar anniversary', () => {
  const z = zakat({ wealth: 60000, debtsDue: 10000, goldGram: 400, start: '2026-01-10', today: '2026-12-04' });
  assert.equal(z.nisab, 34000);
  assert.equal(z.due, 1250);
  assert.equal(z.next, '2026-12-30');
  assert.equal(z.daysLeft, 26);
  assert.equal(zakat({ wealth: 20000, goldGram: 400, today: '2026-12-04' }).due, 0);
});

test('seasons: Ramadan from the Umm al-Qura calendar, monthly amount to put aside', () => {
  const r = nextHijri(9, 1, '2026-12-04');
  assert.ok(r >= '2027-02-05' && r <= '2027-02-10', r);
  const p = seasonPlan([{ id: 'ramadan', name: 'رمضان', hijri: [9, 1], target: 1500, saved: 300 }, { id: 'school', name: 'المدارس', md: [8, 20], target: 1500 }], '2026-12-04');
  assert.equal(p[0].id, 'ramadan');
  assert.equal(p[0].need, 1200);
  assert.equal(p[0].months, 3);
  assert.equal(p[0].perMonth, 400);
  assert.equal(p[1].date, '2027-08-20');
});

test('weekly summary compares with the week before', () => {
  const s = weekSummary([out(100, '2026-12-04', { merchant: 'ستاربكس' }), out(50, '2026-11-29', { category: 'delivery', merchant: 'هنقرستيشن' }), out(300, '2026-11-25')], '2026-12-04');
  assert.equal(s.spent, 150); assert.equal(s.before, 300); assert.equal(s.change, -50);
  assert.deepEqual(s.topCategory, ['coffee', 100]);
});

test('a refund you were waiting for is matched to the money that came back', () => {
  const m = matchRefunds([
    { id: 'p', kind: 'out', amount: 299, refundWait: true, createdAt: 10 },
    { id: 's', kind: 'in', amount: 9000, category: 'in_salary', createdAt: 20 },
    { id: 'r', kind: 'in', amount: 299, category: 'in_refund', createdAt: 30 },
  ]);
  assert.deepEqual(m, [['p', 'r']]);
});
