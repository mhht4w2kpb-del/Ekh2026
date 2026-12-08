import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBankSms, looksLikeTransaction, splitMessages, smsFingerprint, toLatinDigits, parseSmsDate } from '../public/js/parser.mjs';

const cards = [{ id: 'c1', digits: '3301' }, { id: 'c2', digits: '3302' }, { id: 'c3', digits: '3303' }];
const opts = { cards, today: '2026-11-24' };
const p = t => parseBankSms(t, opts);

test('single-line Apple Pay purchase', () => {
  const r = p('شراء عبر Apple Pay بمبلغ 24.00 SAR لدى DUNKIN DONUTS بطاقة *3301');
  assert.equal(r.kind, 'out'); assert.equal(r.amount, 24); assert.equal(r.merchant, 'دانكن');
  assert.equal(r.category, 'coffee'); assert.equal(r.cardId, 'c1'); assert.equal(r.date, '2026-11-24');
});

test('multi-line key:value format with date and time', () => {
  const r = p('شراء إنترنت\nبطاقة:3302;مدى-ابل باي\nمن:AMAZON\nمبلغ:SAR 120.50\nفي:23/11/26 14:30');
  assert.equal(r.kind, 'out'); assert.equal(r.amount, 120.5); assert.equal(r.merchant, 'أمازون');
  assert.equal(r.category, 'shopping'); assert.equal(r.bucket, 'shopping'); assert.equal(r.cardId, 'c2');
  assert.equal(r.date, '2026-11-23'); assert.equal(r.hour, 14);
});

test('POS purchase with amount after number and balance present', () => {
  const r = p('شراء عبر نقاط البيع\nبطاقة مدى: 3303\nمبلغ: 68.50 SAR\nلدى: HUNGERSTATION\nالرصيد: 3,210.00 SAR\nفي: 2026-11-22 21:15');
  assert.equal(r.amount, 68.5); assert.equal(r.merchant, 'هنقرستيشن'); assert.equal(r.category, 'delivery');
  assert.equal(r.cardId, 'c3'); assert.equal(r.date, '2026-11-22'); assert.equal(r.hour, 21);
});

test('balance-first message still picks the transaction amount', () => {
  const r = p('رصيدك المتاح 5,000.00 ريال. تم خصم مبلغ 150.00 ريال لدى JARIR BOOKSTORE');
  assert.equal(r.amount, 150); assert.equal(r.merchant, 'جرير');
});

test('incoming transfer is a deposit from the sender', () => {
  const r = p('حوالة واردة: تم إيداع مبلغ 1,500.00 SAR في حسابك من محمد العتيبي');
  assert.equal(r.kind, 'in'); assert.equal(r.amount, 1500); assert.equal(r.merchant, 'محمد العتيبي'); assert.equal(r.category, 'in_transfer');
});

test('salary deposit with Arabic digits', () => {
  const r = p('إيداع راتب\nالمبلغ: ٩,٥٠٠.٠٠ ريال\nالتاريخ: ٢٧/١١/٢٠٢٦');
  assert.equal(r.kind, 'in'); assert.equal(r.category, 'in_salary'); assert.equal(r.amount, 9500); assert.equal(r.date, '2026-11-27');
});

test('refund is a deposit', () => {
  const r = p('استرداد مبلغ 89.00 SAR من NOON على بطاقة *3301');
  assert.equal(r.kind, 'in'); assert.equal(r.category, 'in_refund');
});

test('outgoing transfer is a withdrawal', () => {
  const r = p('حوالة صادرة بمبلغ 300 SAR إلى عبدالله');
  assert.equal(r.kind, 'out'); assert.equal(r.amount, 300); assert.equal(r.merchant, 'عبدالله');
});

test('transfer between own accounts is neither spend nor income', () => {
  const r = p('تحويل بين حساباتك بمبلغ 2,000.00 ريال');
  assert.equal(r.kind, 'transfer'); assert.equal(r.bucket, null);
  assert.equal(p('سداد بطاقة ائتمانية بمبلغ 900 SAR').kind, 'transfer');
});

test('English purchase format', () => {
  const r = p('Purchase SAR 55.00 at STARBUCKS on 24/11/2026 card 3301');
  assert.equal(r.amount, 55); assert.equal(r.merchant, 'ستاربكس'); assert.equal(r.category, 'coffee'); assert.equal(r.cardId, 'c1');
});

test('foreign currency with SAR equivalent uses SAR', () => {
  const r = p('شراء دولي بمبلغ 100.00 USD لدى NETFLIX ما يعادل 375.00 SAR');
  assert.equal(r.amount, 375); assert.equal(r.currency, 'USD'); assert.equal(r.originalAmount, 100);
});

test('foreign currency without SAR equivalent converts at the set rate', () => {
  const r = p('Purchase USD 20.00 at STEAM');
  assert.equal(r.amount, 75); assert.equal(r.fxApprox, false);
  const e = p('شراء بمبلغ 10 EUR لدى ZARA PARIS');
  assert.equal(e.amount, 41); assert.equal(e.fxApprox, true);
});

test('parenthesised amount', () => {
  const r = p('عملية شراء بمبلغ (45.75) ريال لدى كافيه بارنز');
  assert.equal(r.amount, 45.75); assert.equal(r.category, 'coffee');
});

test('Wallet notifications: merchant from the title line', () => {
  let r = p('STARBUCKS\nSAR 24.00 with Al Rajhi Mada');
  assert.equal(r.merchant, 'ستاربكس'); assert.equal(r.amount, 24); assert.equal(r.kind, 'out'); assert.equal(r.category, 'coffee');
  r = p('HUNGERSTATION\n٦٨٫٥٠ ر.س باستخدام بطاقة مدى');
  assert.equal(r.merchant, 'هنقرستيشن'); assert.equal(r.amount, 68.5);
  r = p('Apple Pay\nNOON: SAR 120.00 with SNB Card');
  assert.equal(r.merchant, 'نون'); assert.equal(r.amount, 120);
  r = p('Refund from AMAZON\nSAR 89.00 to Al Rajhi Card');
  assert.equal(r.merchant, 'أمازون'); assert.equal(r.kind, 'in'); assert.equal(r.category, 'in_refund');
  r = p('Apple Pay\nSAR 15.00 with Mada');
  assert.equal(r.merchant, 'عملية بنكية'); assert.equal(r.amount, 15);
});

test('OTP, offers, declined and balance-only messages are ignored', () => {
  assert.equal(p('رمز التحقق لعملية شراء بمبلغ 50 ريال هو 4821 لا تشاركه'), null);
  assert.equal(p('عرض خاص! خصم 30% عند الدفع ببطاقتك'), null);
  assert.equal(p('إعلان: SAR 99 خصم الجمعة البيضاء'), null);
  assert.equal(p('Black Friday: get SAR 50 off with code SAVE'), null);
  assert.equal(p('تم رفض عملية شراء بمبلغ 200 SAR لدى AMAZON رصيد غير كاف'), null);
  assert.equal(p('رصيدك الحالي 5,000.00 SAR'), null);
  assert.equal(p('هلا وش اخبارك'), null);
});

test('looksLikeTransaction screens personal messages', () => {
  assert.equal(looksLikeTransaction('هلا وش اخبارك؟ نتقابل الساعة 9'), false);
  assert.equal(looksLikeTransaction('شراء بمبلغ 20 SAR'), true);
  assert.equal(looksLikeTransaction('رمز التحقق 1234 مبلغ 20 SAR'), false);
});

test('splitMessages splits pasted batches', () => {
  assert.equal(splitMessages('شراء بمبلغ 1 SAR\n\nشراء بمبلغ 2 SAR').length, 2);
  assert.equal(splitMessages('شراء بمبلغ 1 SAR\nشراء بمبلغ 2 SAR').length, 2);
  assert.equal(splitMessages('شراء\nمبلغ:SAR 5\nلدى:X').length, 1);
});

test('fingerprint ignores whitespace and digit script', () => {
  assert.equal(smsFingerprint('شراء  بمبلغ ٢٠ SAR'), smsFingerprint('شراء بمبلغ 20 SAR'));
  assert.notEqual(smsFingerprint('شراء بمبلغ 20 SAR'), smsFingerprint('شراء بمبلغ 21 SAR'));
  assert.equal(toLatinDigits('١٢٣'), '123');
});

// Real-world shapes, with names and numbers changed.
const STC_OVERDUE = `Hello Ali

Your financing installments no AA1234567CNB of amount SAR 2222.56 is overdue.
Immediate payment is required to minimize the impact on your credit record and to avoid legal actions as per the applicable procedures.
For more information, please reach us at 8001180008
If payment has been made, please ignore this message.
We appreciate your cooperation,
STC Bank`;
const ZAIN_BILL = `عزيزي علي،

نود تذكيرك لسداد المبالغ المستحقة 279.00 ريال، شاملة ضريبة القيمة المضافة، علماً أن تاريخ استحقاق فاتورتك هو: 17/11/2026

يمكنك السداد عبر الرابط التالي:
https://app.sa.zain.com/ar/quickpay?account=1111111111&amount=279.00

أو عن طريق سداد باستخدام رقم الحساب (1111111111).`;
const TAMARA_LATE = 'سدد دفعتك المتأخرة بقيمة 282.17 SAR. الدفعات المتأخرة تؤثر على قدرتك على إجراء عمليات مستقبلية مع تمارا. ادفع الحين: https://tamara.go.link/xxxx';
const FINE = `تم قيد مخالفة:
تجاوز السرعة المحددة بأكثر من 10 الى 20 كم/س  - رصد آلي
رقم المخالفة:
1234567890
رقم الهوية:
1000***
التاريخ:
2026-11-08
الوقت:
23:47
المدينة:
جازان
السيارة:
ا ب ج 1234
القيمة:
113 ريال
ويمكنكم الاعتراض خلال مدة أقصاها (30) يوماً من خلال منصة أبشر.
نأمل المبادرة بالسداد للاستفادة من تخفيض قيمة المخالفة بنسبة 25%`;

test('bills and overdue reminders become claims, not spending', async () => {
  const { claimKey, claimMatchesPayment } = await import('../public/js/parser.mjs');
  let r = p(STC_OVERDUE);
  assert.equal(r.kind, 'claim'); assert.equal(r.issuer, 'STC Bank'); assert.equal(r.amount, 2222.56);
  assert.equal(r.ref, 'AA1234567CNB'); assert.equal(r.overdue, true);
  r = p(ZAIN_BILL);
  assert.equal(r.kind, 'claim'); assert.equal(r.issuer, 'زين'); assert.equal(r.amount, 279); assert.equal(r.dueDate, '2026-11-17'); assert.equal(r.ref, '1111111111');
  r = p(TAMARA_LATE);
  assert.equal(r.kind, 'claim'); assert.equal(r.issuer, 'تمارا'); assert.equal(r.amount, 282.17); assert.equal(r.overdue, true);
  r = p(FINE);
  assert.equal(r.kind, 'claim'); assert.equal(r.issuer, 'مخالفة مرورية'); assert.equal(r.amount, 113); assert.equal(r.ref, '1234567890');
  assert.match(r.note, /25%/);
  // the same reminder twice has the same key; next month's bill does not
  assert.equal(claimKey(p(ZAIN_BILL)), claimKey(p(ZAIN_BILL)));
  assert.notEqual(claimKey(p(ZAIN_BILL)), claimKey(p(ZAIN_BILL.replace('17/11/2026', '17/12/2026'))));
  // a payment that settles it
  const pay = p('شراء عبر Apple Pay بمبلغ 279.00 SAR لدى ZAIN KSA بطاقة *3301');
  assert.equal(pay.kind, 'out');
  assert.equal(claimMatchesPayment(p(ZAIN_BILL), pay), true);
  assert.equal(claimMatchesPayment(p(TAMARA_LATE), pay), false);
  // payment confirmations stay transactions
  assert.equal(p('تم سداد فاتورة زين بمبلغ 279.00 ريال بنجاح').kind, 'out');
});

test('money to and from a stock portfolio is a transfer, not spending or income', async () => {
  let r = p('تم إيداع مبلغ 1,000.00 ريال في محفظة الأسهم من حسابك رقم ***5521');
  assert.equal(r.kind, 'transfer'); assert.equal(r.invest, 'to'); assert.equal(r.amount, 1000); assert.equal(r.accountDigits, '5521');
  r = p('حوالة صادرة بمبلغ 2,500 SAR إلى الراجحي المالية');
  assert.equal(r.kind, 'transfer'); assert.equal(r.invest, 'to'); assert.equal(r.broker, 'الراجحي المالية'); assert.match(r.merchant, /الراجحي المالية/);
  r = p('حوالة واردة بمبلغ 800 SAR من دراية إلى حسابك ***5521');
  assert.equal(r.kind, 'transfer'); assert.equal(r.invest, 'from'); assert.equal(r.broker, 'دراية');
  r = p('شراء عبر Apple Pay بمبلغ 24.00 SAR لدى STARBUCKS بطاقة *3301');
  assert.equal(r.invest, null); assert.equal(r.kind, 'out');
});

test('dividend deposit: company name, own category, masked account number', () => {
  const r = p('ايداع: 4.42 ريال\nأرباح: أرامكو السعودية \nلفترة: الربع الثالث 2026 \nحساب: 444******01');
  assert.equal(r.kind, 'in'); assert.equal(r.amount, 4.42); assert.equal(r.category, 'in_dividend');
  assert.equal(r.merchant, 'أرباح أرامكو السعودية'); assert.equal(r.payPeriod, 'الربع الثالث 2026'); assert.equal(r.accountDigits, '01');
  const e = p('Dividend credited SAR 12.50 from SABIC to account ****7781');
  assert.equal(e.category, 'in_dividend'); assert.equal(e.accountDigits, '7781');
  assert.equal(p('تم إيداع مبلغ 1,000.00 ريال في محفظة الأسهم من حسابك رقم ***5521').accountDigits, '5521');
});

test('personal messages that mention money are not transactions', () => {
  assert.equal(p('حوّل لي 50 ريال الله يعافيك'), null);
  assert.equal(p('العشاء علي، كلفني 120 ريال 😂'), null);
  assert.equal(looksLikeTransaction('عطني 100 ريال بكرة'), false);
  // bank messages still pass
  assert.equal(p('STARBUCKS\nSAR 24.00 with Al Rajhi Mada').amount, 24);
  assert.equal(p('Apple Pay\nSAR 15.00 with SNB Visa').amount, 15);
  assert.equal(p('حوالة واردة: تم إيداع مبلغ 1,500.00 SAR في حسابك من محمد').amount, 1500);
});

test('"بطاقتك" counts as a banking word', () => {
  assert.equal(looksLikeTransaction('عملية على بطاقتك SAR من شخص 12'), true);
  assert.equal(p('تم خصم 30 ريال من بطاقتك لدى PANDA').amount, 30);
});

test('yy/mm/d date and account digits in a "من:" field', () => {
  const p = parseBankSms('شراء انترنت\nبطاقة:7711;مدى\nمن:5511\nمبلغ:USD 23.00\nلدى:ANTHROPIC* CLAUDE SUB\nفي:26/11/9 01:17', { today: '2026-11-26' });
  assert.equal(p.kind, 'out');
  assert.equal(p.date, '2026-11-09');
  assert.equal(p.hour, 1);
  assert.equal(p.accountDigits, '5511');
  assert.equal(p.merchant, 'Claude');
  assert.equal(p.originalAmount, 23);
  assert.equal(parseSmsDate('في:26/11/26 21:15'), '2026-11-26');
  assert.equal(parseSmsDate('15/11/2026'), '2026-11-15');
});

test('balance after the operation is read, credit limits are not', () => {
  assert.equal(parseBankSms('شراء\nمبلغ:SAR 50\nلدى:X\nالرصيد:880.10 ريال', { today: '2026-11-26' }).balanceAfter, 880.1);
  assert.equal(parseBankSms('Purchase SAR 20 at X card *3301. Available balance SAR 99.5', { today: '2026-11-26' }).balanceAfter, 99.5);
  assert.equal(parseBankSms('شراء بطاقة ائتمانية مبلغ 20 SAR الحد المتاح: 5000 SAR', { today: '2026-11-26' }).balanceAfter, null);
});

test('moving money to or from the savings account is a transfer', () => {
  const a = parseBankSms('تم تحويل مبلغ 1,000.00 ريال من حسابك 5511 إلى حساب الادخار', { today: '2026-11-26' });
  assert.equal(a.kind, 'transfer'); assert.equal(a.savings, 'to'); assert.equal(a.amount, 1000);
  const b = parseBankSms('حوالة واردة مبلغ 200 SAR من حساب التوفير إلى حسابك', { today: '2026-11-26' });
  assert.equal(b.kind, 'transfer'); assert.equal(b.savings, 'from');
});

test('topping up an e-wallet (Barq, STC Pay) and getting money back are transfers', () => {
  const o = { today: '2026-11-26' };
  const a = parseBankSms('شراء انترنت\nبطاقة:7711;مدى\nمن:5511\nمبلغ:SAR 200.00\nلدى:BARQ\nفي:26/11/26 10:00', o);
  assert.equal(a.kind, 'transfer'); assert.equal(a.ewallet, 'to'); assert.equal(a.walletName, 'برق'); assert.equal(a.merchant, 'شحن برق');
  const b = parseBankSms('حوالة واردة\nإلى:5511\nمبلغ:SAR 150\nمن:برق\nفي:26/11/26 10:00', o);
  assert.equal(b.kind, 'transfer'); assert.equal(b.ewallet, 'from');
  assert.equal(parseBankSms('شحن محفظة STC Pay بمبلغ 100 ريال من حسابك 5511', o).walletName, 'STC Pay');
  // paying a shop with the Barq card is spending, from the Barq wallet
  const c = parseBankSms('شراء\nبطاقة:برق\nمبلغ:SAR 30\nلدى:NOON', o);
  assert.equal(c.kind, 'out'); assert.equal(c.walletName, 'برق');
  // a telegram (برقية) or a shipping fee is not a wallet
  assert.equal(parseBankSms('شراء عبر Apple Pay بمبلغ 24.00 SAR لدى DUNKIN DONUTS بطاقة *3301', o).kind, 'out');
});

test('Rajhi Visa top-up of Barq with "رصيد:" line', () => {
  const p = parseBankSms('شراء إنترنت\nبطاقة:6611 ;فيزا-ابل باي\nمبلغ:200 SAR\nلدى:barq\nرصيد:1033.82 SAR\n؜6/3/26 21:03', { today: '2026-11-26' });
  assert.equal(p.kind, 'transfer'); assert.equal(p.ewallet, 'to'); assert.equal(p.amount, 200);
  assert.equal(p.balanceAfter, 1033.82); assert.equal(p.hour, 21);
});

test('short dates in either order never land in the future', () => {
  const o = { today: '2026-11-26' };
  const p = parseBankSms('شراء انترنت\nبطاقة:7711;مدى-ابل باي\nمن:5512\nمبلغ:SAR 22 \nلدى:barq\n؜25-12-27 05:37', o);
  assert.equal(p.date, '2025-12-27'); assert.equal(p.kind, 'transfer'); assert.equal(p.accountDigits, '5512'); assert.equal(p.hour, 5);
  assert.equal(parseSmsDate('26/11/9', '2026-11-26'), '2026-11-09');
  assert.equal(parseSmsDate('6/3/26', '2026-11-26'), '2026-03-06');
  assert.equal(parseSmsDate('26/11/26', '2026-11-26'), '2026-11-26');
  assert.equal(parseSmsDate('17/11/2026'), '2026-11-17');
});

test('a payment verification code (OTP) with an amount is not a purchase', () => {
  const otp = 'رسالة التحقق للدفع\n\nننصح بعدم مشاركة الرمز لحمايتك من الاحتيال\nالرمز:961772\nبطاقة:*7711\nمبلغ:SAR 360.00\nلدى:STEAMGAMES.COM 4259522985\nفي:26/11/26 23:13';
  assert.equal(parseBankSms(otp, { today: '2026-11-27' }), null);
  assert.equal(looksLikeTransaction(otp), false);
  // the real purchase right after it is still read
  const buy = parseBankSms('شراء انترنت\nبطاقة:7711;مدى\nمن:5511\nمبلغ:SAR 360.00\nلدى:STEAMGAMES.COM 4259522\nفي:26/11/26 23:14', { today: '2026-11-27' });
  assert.equal(buy.kind, 'out'); assert.equal(buy.amount, 360); assert.equal(buy.hour, 23);
});

test('a "new bill issued" notice is a claim, not a purchase or a wallet top-up', () => {
  const t = 'نود فقط اشعارك بصدور فاتورة جديدة للرقم 0500000000\nبمبلغ إجمالي 518.02 ريال.\n(رقم الحساب: 5221707754)\nيمكنك السداد مباشرة عبر الرابط ادناه\nكما يمكنك دفع جميع فواتيرك عبر تطبيق stc Pay.\nسدّد فاتورتك خلال 28 يوم من تاريخ إصدار الفاتورة';
  const p = parseBankSms(t, { today: '2026-11-27' });
  assert.equal(p.kind, 'claim'); assert.equal(p.issuer, 'STC'); assert.equal(p.amount, 518.02);
});

test('loan installment: the installment is the amount, the remaining balance is kept apart', () => {
  const p = parseBankSms('خصم: قسط تمويل 058\nمن: 5512\nالقسط: 2500.00 SAR\nالمبلغ المتبقي: 85000.00 SAR\n؜27/11/26 20:17', { today: '2026-11-27' });
  assert.equal(p.kind, 'out'); assert.equal(p.amount, 2500); assert.equal(p.loanRemaining, 85000);
  assert.equal(p.accountDigits, '5512'); assert.equal(p.date, '2026-11-27'); assert.equal(p.hour, 20);
});

test('the shop is recognised from the message: known names, terminal numbers and cities dropped', async () => {
  const { recognizeMerchant } = await import('../public/js/merchant.mjs');
  assert.deepEqual(recognizeMerchant('STEAMGAMES.COM 4259522'), { name: 'Steam', category: 'other', known: true });
  assert.equal(recognizeMerchant('JAHEZ INTERNATIONAL RIYADH').name, 'جاهز');
  assert.equal(recognizeMerchant('ALDREES 4512').category, 'car');
  assert.equal(recognizeMerchant('MOHAMMED BAKERY 0042 RIYADH SA').name, 'Mohammed Bakery');
  assert.equal(recognizeMerchant('AlRajhiBank').name, 'عملية بنكية');
  assert.equal(recognizeMerchant('مخبز الحي').name, 'مخبز الحي');
  const p = parseBankSms('شراء انترنت\nبطاقة:7711;مدى\nمن:5511\nمبلغ:SAR 42\nلدى:KEETA 88123 JEDDAH', { today: '2026-11-29' });
  assert.equal(p.merchant, 'كيتا'); assert.equal(p.category, 'delivery'); assert.equal(p.merchantRaw, 'KEETA 88123 JEDDAH');
});

test('unknown shops are classified from words in the name, or flagged to ask the owner', async () => {
  const { recognizeMerchant } = await import('../public/js/merchant.mjs');
  assert.equal(recognizeMerchant('مطعم الريف 0021').category, 'delivery');
  assert.equal(recognizeMerchant('ABU SAAD CAR WASH').category, 'car');
  assert.equal(recognizeMerchant('مغسلة النخبة').category, 'other');
  assert.equal(recognizeMerchant('AL NOOR SUPERMARKET').category, 'shopping');
  assert.equal(recognizeMerchant('محمصة الريم').category, 'coffee');
  const known = parseBankSms('شراء\nبطاقة:7711;مدى\nمبلغ:SAR 30\nلدى:مطعم الريف', { today: '2026-11-30' });
  assert.equal(known.category, 'delivery'); assert.equal(known.needsCategory, undefined);
  const odd = parseBankSms('شراء\nبطاقة:7711;مدى\nمبلغ:SAR 75\nلدى:ABDULLAH ALQAHTANI EST', { today: '2026-11-30' });
  assert.equal(odd.needsCategory, true); assert.equal(odd.category, 'other');
});

test('Messages notification titled with the bank: the shop comes from the body', () => {
  const opts = { cards: [], today: '2026-12-04' };
  assert.equal(parseBankSms('AlRajhiBank\nشراء عبر أبل باي\nبمبلغ 13 ريال\nمن بنده\nفي 01/12/26 10:12', opts).merchant, 'بنده');
  assert.equal(parseBankSms('AlRajhiBank\nشراء انترنت بطاقة:1111;مدى من:2222 مبلغ:SAR 61 لدى:HUNGERSTATION في:26/12/1 01:17', opts).merchant, 'هنقرستيشن');
  assert.equal(parseBankSms('شراء انترنت بطاقة:1111;مدى من:2222 مبلغ:SAR 61 لدى:HUNGERSTATION في:26/12/1 01:17', opts).merchant, 'هنقرستيشن');
});
