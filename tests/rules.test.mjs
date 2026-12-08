import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBankSms } from '../public/js/parser.mjs';
import { applyRules, normMerchant } from '../public/js/rules.mjs';

const settings = {
  obligations: [
    { id: 'ob1', name: 'قرض شخصي', amount: 2500, paid: false },
    { id: 'ob2', name: 'فاتورة جوال', amount: 300.45, paid: false },
    { id: 'ob4', name: 'فاتورة إنترنت', amount: 279, paid: false },
    { id: 'ob5', name: 'اشتراك النادي', amount: 250, paid: false },
  ],
  merchantRules: {},
};
const run = (t, s = settings) => applyRules(parseBankSms(t, { today: '2026-11-26', cards: [{ id: 'c1', digits: '3301' }] }), s, t);

test('phone bill payment goes to fixed obligations, not the daily allowance', () => {
  const r = run('سداد فاتورة STC بمبلغ 300.45 ريال من بطاقة *3301');
  assert.equal(r.bucket, 'fixed'); assert.equal(r.obligationId, 'ob2'); assert.equal(r.category, 'bills');
});

test('exact amount matches even without bill words', () => {
  const r = run('شراء عبر Apple Pay بمبلغ 300.45 SAR لدى STC PAY بطاقة *3301');
  assert.equal(r.obligationId, 'ob2');
});

test('close amount needs a name or bill hint', () => {
  assert.equal(run('سداد فاتورة زين بمبلغ 281.50 ريال').obligationId, 'ob4');
  assert.equal(run('شراء بمبلغ 250.00 SAR لدى FITNESS TIME بطاقة *3301').obligationId, 'ob5');
  const coffee = run('شراء بمبلغ 251.00 SAR لدى STARBUCKS بطاقة *3301');
  assert.equal(coffee.obligationId, undefined); assert.notEqual(coffee.bucket, 'fixed');
});

test('a bill or installment not in the list still stays out of the daily allowance', () => {
  const sec = run('سداد فاتورة الكهرباء بمبلغ 180.00 ريال');
  assert.equal(sec.bucket, 'fixed'); assert.equal(sec.merchant, 'سداد الكهرباء');
  assert.equal(run('خصم قسط تمويل بمبلغ 900 SAR').bucket, 'fixed');
});

test('a saved shop rule wins', () => {
  const s = { ...settings, merchantRules: { [normMerchant('BARNS COFFEE')]: { bucket: 'weekly', category: 'coffee' } } };
  const r = run('شراء عبر Apple Pay بمبلغ 18.00 SAR لدى BARNS COFFEE بطاقة *3301', s);
  assert.equal(r.bucket, 'weekly'); assert.equal(r.rule, true);
});

test('normal small purchase is untouched', () => {
  const r = run('شراء عبر Apple Pay بمبلغ 24.00 SAR لدى DUNKIN DONUTS بطاقة *3301');
  assert.equal(r.bucket, 'daily');
});

test('a fill-up at a station goes to the petrol obligation, maintenance stays in the car reserve', () => {
  const settings = { obligations: [{ id: 'obF', name: 'بنزين السيارة', amount: 400 }] };
  const fill = applyRules(parseBankSms('شراء\nبطاقة:7711;مدى-ابل باي\nمبلغ:SAR 55\nلدى:ALDREES 4512', { today: '2026-11-26' }), settings, 'لدى:ALDREES 4512');
  assert.equal(fill.obligationId, 'obF'); assert.equal(fill.bucket, 'fixed');
  const oil = applyRules(parseBankSms('شراء\nبطاقة:7711;مدى\nمبلغ:SAR 180\nلدى:PETROMIN EXPRESS', { today: '2026-11-26' }), settings, 'لدى:PETROMIN EXPRESS');
  assert.equal(oil.bucket, 'car'); assert.equal(oil.obligationId, undefined);
});

test("the driver's fill-up on his card is his, not the owner's petrol obligation", () => {
  const settings = { obligations: [{ id: 'obF', name: 'بنزين السيارة', amount: 400 }], cards: [{ id: 'cDrv', digits: '7002', holder: 'السواق' }, { id: 'cMe', digits: '7711' }] };
  const p = parseBankSms('شراء\nبطاقة:7002;مدى\nمبلغ:SAR 120\nلدى:ALDREES 4512', { today: '2026-11-29', cards: settings.cards });
  assert.equal(p.cardId, 'cDrv');
  const r = applyRules(p, settings, 'لدى:ALDREES 4512');
  assert.equal(r.obligationId, undefined); assert.notEqual(r.bucket, 'fixed');
  // no card number in the message: the owner's own card, not the driver's
  assert.equal(parseBankSms('شراء عبر Apple Pay بمبلغ 24 SAR لدى DUNKIN', { today: '2026-11-29', cards: settings.cards }).cardId, 'cMe');
});

test('a shop the user renamed keeps its name for the next messages', () => {
  const settings = { merchantRules: { [normMerchant('ALMARAI FOODS 0012')]: { name: 'بقالة الحي', bucket: 'daily', category: 'shopping' } } };
  const p = parseBankSms('شراء\nبطاقة:7711;مدى\nمبلغ:SAR 18\nلدى:ALMARAI FOODS 0012', { today: '2026-11-29' });
  const r = applyRules(p, settings, '');
  assert.equal(r.merchant, 'بقالة الحي'); assert.equal(r.category, 'shopping');
});

test("the owner's answer about a shop is used for its next purchases", () => {
  const settings = { merchantRules: { [normMerchant('ABDULLAH ALQAHTANI EST')]: { name: 'Abdullah Alqahtani', category: 'car' } } };
  const p = parseBankSms('شراء\nبطاقة:7711;مدى\nمبلغ:SAR 75\nلدى:ABDULLAH ALQAHTANI EST', { today: '2026-11-30' });
  const r = applyRules(p, settings, '');
  assert.equal(r.category, 'car'); assert.equal(r.bucket, 'car'); assert.equal(r.needsCategory, undefined);
});
