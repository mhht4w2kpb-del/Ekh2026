import { recognizeMerchant, isBankName } from './merchant.mjs';
// Shared bank-SMS parser. Used by the page (public/js/app.js) and by the
// inbox function on the server (netlify/functions/inbox.mts), so a message
// is read the same way wherever it arrives.

export const DEFAULT_FX = { USD: 3.75, EUR: 4.1, GBP: 4.8, AED: 1.021, QAR: 1.03, BHD: 9.95, KWD: 12.2, OMR: 9.74, EGP: 0.077, JOD: 5.29, TRY: 0.09 };

const CURRENCY_WORDS = [
  [/^(?:SAR|SR|ر\.?س|ريال(?: سعودي)?|ريالا)$/i, 'SAR'],
  [/^(?:USD|US\$|\$|دولار(?: أمريكي)?)$/i, 'USD'],
  [/^(?:EUR|€|يورو)$/i, 'EUR'],
  [/^(?:GBP|£|جنيه استرليني|جنيه إسترليني)$/i, 'GBP'],
  [/^(?:AED|درهم(?: إماراتي)?)$/i, 'AED'],
  [/^(?:QAR|ريال قطري)$/i, 'QAR'],
  [/^(?:BHD|دينار بحريني)$/i, 'BHD'],
  [/^(?:KWD|دينار كويتي)$/i, 'KWD'],
  [/^(?:OMR|ريال عماني)$/i, 'OMR'],
  [/^(?:EGP|جنيه مصري|جنيه)$/i, 'EGP'],
  [/^(?:JOD|دينار أردني)$/i, 'JOD'],
  [/^(?:TRY|ليرة(?: تركية)?)$/i, 'TRY']
];
const CUR_RE = 'SAR|SR|ر\\.?س|ريال(?: سعودي| قطري| عماني)?|ريالا|USD|US\\$|\\$|دولار(?: أمريكي)?|EUR|€|يورو|GBP|£|جنيه(?: استرليني| إسترليني| مصري)?|AED|درهم(?: إماراتي)?|QAR|BHD|KWD|OMR|EGP|JOD|TRY|ليرة(?: تركية)?|دينار(?: بحريني| كويتي| أردني)?';
const NUM_RE = '([0-9]{1,3}(?:,[0-9]{3})+(?:\\.[0-9]{1,2})?|[0-9]+(?:\\.[0-9]{1,2})?)';

export function currencyCode(word) {
  const w = String(word || '').trim();
  for (const [re, code] of CURRENCY_WORDS) if (re.test(w)) return code;
  return null;
}

export function toLatinDigits(str) {
  return String(str || '')
    .replace(/[٠-٩]/g, d => '0123456789'['٠١٢٣٤٥٦٧٨٩'.indexOf(d)])
    .replace(/[۰-۹]/g, d => '0123456789'['۰۱۲۳۴۵۶۷۸۹'.indexOf(d)])
    .replace(/٫/g, '.').replace(/٬/g, ',');
}

export function detectCategory(text) {
  const lower = (text || '').toLowerCase();
  if (/tabby|tamara|تابي|تمارا/.test(lower)) return 'bnpl';
  if (/hungerstation|jahez|keeta|toyou|mrsool|ninja|chefz|هنقرستيشن|هنقر|جاهز|كيتا|مرسول|تو يو|نينجا|albaik|البيك|mcdonald|ماكدونالدز|kfc|kudu|كودو|restaurant|مطعم|شاورما|برجر|burger|pizza|بيتزا/.test(lower)) return 'delivery';
  if (/coffee|cafe|café|dunkin|starbucks|half million|barns|tim hortons|كوفي|قهوة|كافيه|بارنز|دانكن|ستاربكس|مقهى|هاف مليون/.test(lower)) return 'coffee';
  if (/petromin|بترومين|تأمين|صيانة|كفرات|ورشة|زيت|تعاونية|بوبا|ميدغلف|aldrees|الدريس|ساسكو|sasco|محطة|petrol|fuel|naft|نفط|بنزين/.test(lower)) return 'car';
  if (/amazon|امازون|أمازون|noon|نون|jarir|جرير|extra|اكسترا|zara|shein|شي ان|ikea|ايكيا|centrepoint|سنتربوينت|panda|بنده|danube|الدانوب|othaim|العثيم|tamimi|التميمي|lulu|لولو|carrefour|كارفور/.test(lower)) return 'shopping';
  return 'other';
}

// money moved to / from the user's own savings account
export const SAVINGS_RE = /(?:حساب|وعاء|محفظة)\s*(?:ال)?(?:ادخار|إدخار|الادخار|توفير|التوفير)|حساب الادخار|حساب التوفير|savings? account|حصالة/i;
export function detectSavings(text) {
  const t = String(text || '');
  if (!SAVINGS_RE.test(t)) return null;
  return /(?:وارد|واردة|مستلم|استلام|credited|received)[^.]{0,60}(?:من|from)\s/i.test(t) || /سحب من (?:ال)?حساب (?:ال)?(?:ادخار|توفير)|from (?:your )?savings/i.test(t) ? 'from' : 'to';
}
const TRANSFER_RE = /بين حساباتك|بين حساباتي|تحويل داخلي|تحويل بين|إلى حسابك (?:الآخر|الاخر)|سداد (?:بطاقة|البطاقة) (?:ال)?ائتمان|سداد بطاقة|credit card payment|own account|between your accounts|internal transfer/i;

// Money moved to or from a stock / investment account: not spending, not income.
export const BROKERS = [
  [/الراجحي المالية|al ?rajhi capital/i, 'الراجحي المالية'], [/الأهلي المالية|الاهلي المالية|snb ?capital/i, 'الأهلي المالية'],
  [/الإنماء للاستثمار|الانماء للاستثمار|alinma ?invest/i, 'الإنماء للاستثمار'], [/دراية|derayah/i, 'دراية'],
  [/الجزيرة كابيتال|الجزيرة للأسواق|aljazira ?capital/i, 'الجزيرة كابيتال'], [/الرياض المالية|riyad ?capital/i, 'الرياض المالية'],
  [/البلاد المالية|البلاد للاستثمار|albilad ?capital/i, 'البلاد المالية'], [/السعودي الفرنسي كابيتال|sfc|fransi ?capital/i, 'الفرنسي كابيتال'],
  [/\bsahm\b|منصة سهم|تطبيق سهم/i, 'سهم'], [/thndr|ثاندر/i, 'ثاندر'], [/يقين|yaqeen/i, 'يقين كابيتال'], [/الاستثمار كابيتال|icap/i, 'الاستثمار كابيتال'],
];
const INVEST_RE = /محفظة (?:ال)?(?:أسهم|اسهم|استثمار|استثمارية|تداول)|المحفظة الاستثمارية|حساب (?:ال)?(?:استثمار|استثماري|تداول|وساطة)|investment (?:account|portfolio)|brokerage|trading account/i;
export function detectInvest(text) {
  const t = String(text || '');
  const broker = BROKERS.find(([re]) => re.test(t))?.[1] || null;
  if (!broker && !INVEST_RE.test(t)) return null;
  // money comes back from the portfolio when the message is an incoming credit *from* it
  const back = /(?:وارد|واردة|مستلم|استلام|credited|received)[^.]{0,60}(?:من|from)\s/i.test(t) || /سحب من (?:ال)?محفظة|withdrawal from (?:your )?(?:investment|portfolio)/i.test(t);
  return { broker, direction: back ? 'from' : 'to' };
}

// Digital wallets the user tops up from the bank (برق، STC Pay، urpay...). Moving money into or out of
// them is a transfer between the user's own money, not spending or income.
export const EWALLETS = [
  [/برق(?![\u0621-\u064A])|\bbarq\b/i, 'برق'], [/stc ?pay|اس تي سي باي|إس تي سي باي/i, 'STC Pay'], [/\burpay\b|يور ?باي/i, 'urpay'],
  [/\btiqmo\b|تيقمو/i, 'tiqmo'], [/friendi ?pay|فرندي باي/i, 'Friendi Pay'], [/mobily ?pay|موبايلي باي/i, 'Mobily Pay'],
  [/\bhala ?(?:pay|wallet)\b|محفظة هلا/i, 'هلا'], [/alinma ?pay|الإنماء باي|الانماء باي/i, 'alinma pay'],
];
const TOPUP_RE = /(?:شحن|تعبئة|تعبئه|إضافة رصيد|اضافة رصيد|إضافة أموال|اضافة اموال)\s*(?:إلى\s*|الى\s*|ل)?(?:ال)?محفظ|شحن محفظتك|top[- ]?up|add(?:ed)? money|wallet (?:top|load|funding)/i;
const MOVE_RE = /حوالة|حواله|تحويل|transfer|لدى|إلى|الى|\bto\b|\bat\b|من|from/i;
export function detectEwallet(text) {
  const t = String(text || '');
  const name = EWALLETS.find(([re]) => re.test(t))?.[1] || null;
  const topUp = TOPUP_RE.test(t);
  if (!topUp && !(name && MOVE_RE.test(t))) return null;
  // a purchase paid *with* the wallet at another shop is spending, not a move ("شراء بطاقة برق لدى نون")
  if (name && !topUp && /(?:شراء|purchase)/i.test(t)) {
    const merchant = (t.match(/(?:لدى|عند|\bat\b)\s*[:：]?\s*([^\n]+)/i) || [])[1] || '';
    if (!EWALLETS.some(([re]) => re.test(merchant))) return null;
  }
  const back = /(?:وارد|واردة|وارده|مستلم|استلام|استرداد|credited|received|refund)/i.test(t) && !topUp;
  return { name, direction: back ? 'from' : 'to' };
}

export function detectKind(text) {
  const t = (text || '').toLowerCase();
  if (TRANSFER_RE.test(t) || detectInvest(text) || detectSavings(text) || detectEwallet(text)) return 'transfer';
  const inRe = /إيداع|ايداع|اودع|أودع|حوالة واردة|حواله وارده|تحويل وارد|واردة|وارده|وارد|استلام|استرداد|مسترد|إرجاع|ارجاع|راتب|credited|credit to|deposit|received|refund|salary|incoming/;
  const outRe = /شراء|خصم|سحب|صادرة|صادره|صادر|مدين|سداد|دفع|debited|purchase|withdraw|paid|payment|pos|apple pay|مدى|اشتراك|فاتورة/;
  const isIn = inRe.test(t), isOut = outRe.test(t);
  if (isIn && !/حوالة صادرة|حواله صادره|تحويل صادر|سحب|شراء/.test(t)) return 'in';
  if (isOut) return 'out';
  return isIn ? 'in' : 'out';
}

const DIVIDEND_RE = /أرباح|ارباح|توزيعات|توزيع نقدي|dividend/i;
export function detectIncomeCategory(text) {
  const t = (text || '').toLowerCase();
  if (DIVIDEND_RE.test(t)) return 'in_dividend';
  if (/راتب|رواتب|salary|payroll/.test(t)) return 'in_salary';
  if (/استرداد|مسترد|إرجاع|ارجاع|refund|reversal|عكس/.test(t)) return 'in_refund';
  if (/حوال|تحويل|transfer/.test(t)) return 'in_transfer';
  return 'in_other';
}

/**
 * Banks write short dates both ways: "6/3/26" (day/month/year) and "26/11/9" or "25-12-27" (year-month-day).
 * Both readings are tried; a transaction cannot be in the future, so with `today` the reading that is not
 * ahead of today (and is the most recent) wins. Without `today` (due dates) day/month/year is preferred.
 */
export function parseSmsDate(text, today = null) {
  let m = text.match(/(20\d{2})[-\/.](\d{1,2})[-\/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = text.match(/(?:^|[^\d])(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{1,4})(?!\d)/);
  if (!m) return null;
  const mk = (y, mo, d) => {
    y = String(y).length <= 2 ? 2000 + Number(y) : Number(y);
    mo = Number(mo); d = Number(d);
    if (!(y >= 2020 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  const dmy = mk(m[3], m[2], m[1]);
  const ymd = m[3].length <= 2 ? mk(m[1], m[2], m[3]) : null;
  const cands = [dmy, ymd].filter(Boolean);
  if (today) {
    const limit = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    const past = cands.filter(c => c <= limit).sort().reverse();
    if (past.length) return past[0];
  }
  return cands[0] || null;
}

/** The balance the bank states after the operation ("الرصيد: SAR 1,234.56", "رصيدك المتاح 900 ريال"). Credit limits are ignored. */
export function parseSmsBalance(text) {
  const t = toLatinDigits(text);
  const re = new RegExp('(?:الرصيد|رصيدك|رصيد الحساب|الرصيد المتاح|الرصيد الحالي|رصيد|available balance|balance|bal\\.?)(?:\\s*(?:المتاح|الحالي|المتوفر|is|after))?\\s*[:\\-]?\\s*(?:(?:' + CUR_RE + ')\\s*)?(-?)\\s*' + NUM_RE + '(?:\\s*(?:' + CUR_RE + '))?', 'i');
  const m = t.match(re);
  if (!m) return null;
  if (/الحد|limit/i.test(t.slice(Math.max(0, m.index - 12), m.index))) return null;
  const v = parseFloat(m[2].replace(/,/g, ''));
  return Number.isFinite(v) ? (m[1] ? -v : v) : null;
}

export function parseSmsTime(text) {
  const m = text.match(/(?:^|[^\d:])([01]?\d|2[0-3]):([0-5]\d)(?!\d)/);
  return m ? Number(m[1]) : null;
}

// "key: value" lines, used by many Saudi banks (e.g. "مبلغ:SAR 25", "لدى:STARBUCKS")
function fields(raw) {
  const out = {};
  for (const line of String(raw).split(/\r?\n/)) {
    const m = line.match(/^\s*([^:：]{1,20})\s*[:：]\s*(.+?)\s*$/);
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
}
function pick(f, names) {
  for (const k of Object.keys(f)) if (names.test(k)) return f[k];
  return null;
}

function findAmount(text) {
  const cands = [];
  const before = new RegExp('(' + CUR_RE + ')\\s*[:\\-]?\\s*\\(?' + NUM_RE + '\\)?', 'gi');
  const after = new RegExp('\\(?' + NUM_RE + '\\)?\\s*(' + CUR_RE + ')(?![a-z])', 'gi');
  let m;
  while ((m = before.exec(text))) cands.push({ idx: m.index, cur: currencyCode(m[1]), num: m[2] });
  while ((m = after.exec(text))) cands.push({ idx: m.index, cur: currencyCode(m[2]), num: m[1] });
  if (!cands.length) {
    const kw = text.match(new RegExp('(?:بمبلغ|مبلغ|المبلغ|amount)\\s*[:\\-]?\\s*\\(?' + NUM_RE, 'i'));
    if (kw) cands.push({ idx: kw.index, cur: 'SAR', num: kw[1] });
  }
  if (!cands.length) return null;
  // prefer an amount next to "مبلغ"; skip balances ("الرصيد ... SAR 1000")
  const scored = cands.map(c => {
    const lead = text.slice(Math.max(0, c.idx - 25), c.idx);
    let score = 0;
    if (/(?:مبلغ|amount|بمبلغ)\s*[:\-]?\s*$/i.test(lead) || /(?:مبلغ|amount)/i.test(lead)) score += 2;
    if (/(?:القسط|قسط|الدفعة|installment)\s*[:\-]?\s*$/i.test(lead)) score += 3;
    if (/(?:رصيد|balance|المتاح|available|الحد)/i.test(lead)) score -= 5;
    // what is still owed on a loan or card is not what left the account now
    if (/(?:المتبقي|متبقي|المتبقية|باقي|remaining|outstanding|الإجمالي للتمويل|اجمالي التمويل)/i.test(lead)) score -= 6;
    return { ...c, score };
  }).filter(c => c.cur).sort((a, b) => b.score - a.score || a.idx - b.idx);
  if (!scored.length || scored[0].score < -1) return null;
  const val = parseFloat(String(scored[0].num).replace(/,/g, ''));
  if (!(val > 0)) return null;
  // foreign purchase with an SAR equivalent ("ما يعادل 375 ريال")
  const sar = scored.find(c => c.cur === 'SAR' && c.score > -1);
  return { value: val, currency: scored[0].cur, sarValue: sar ? parseFloat(String(sar.num).replace(/,/g, '')) : null };
}

const OTP_RE = /رسالة التحقق|التحقق للدفع|ننصح بعدم مشاركة|بعدم مشاركة الرمز|الرمز\s*[:：]\s*\d|رمز التحقق|رمز التفعيل|رمز الدخول|كلمة المرور لمرة|كلمة مرور لمرة|OTP|verification code|one[- ]time password|لا تشارك(?:ه)? (?:الرمز|مع)/i;
// A bank message always carries a banking word. Without one ("حوّل لي 50 ريال" from a friend) it is not a transaction.
const BANK_WORD_RE = /شراء|خصم|سحب|ايداع|إيداع|أودع|اودع|حوالة|حواله|تحويل|سداد|مبلغ|بمبلغ|دفع|مدفوع|استرداد|مسترد|راتب|أرباح|ارباح|توزيعات|بطاق|حساب|نقاط البيع|صراف|purchase|debit|credit|deposit|withdraw|transfer|payment|refund|dividend|\bpos\b|apple pay|mada|مدى|\bcard\b|account|visa|master ?card|\bbank\b|بنك|مصرف|rajhi|الراجحي|\bsnb\b|الأهلي|الاهلي|alinma|الإنماء|الانماء|riyad|الرياض|albilad|البلاد|stc ?pay|urpay|d360|tabby|tamara|تابي|تمارا|with .{0,40}(?:card|bank)/i;
const NOT_TX_RE = /رسالة التحقق|التحقق للدفع|ننصح بعدم مشاركة|بعدم مشاركة الرمز|الرمز\s*[:：]\s*\d|رمز التحقق|رمز التفعيل|رمز الدخول|كلمة المرور لمرة|كلمة مرور لمرة|OTP|verification code|one[- ]time password|لا تشارك(?:ه)? (?:الرمز|مع)|خصم \d+ ?%|عرض خاص|عروض|إعلان|اعلان|تخفيضات|الجمعة البيضاء|black friday|كوبون|coupon|promo|كود الخصم|احصل على|سارع|تم رفض|مرفوضة|declined|رصيد غير كاف|insufficient/i;

/**
 * Parse one bank SMS / notification.
 * @param {string} rawText
 * @param {{cards?: {id:string,digits:string}[], today?: string, fx?: Record<string,number>}} opts
 * @returns {null | {kind:'out'|'in'|'transfer'|'claim', amount:number, currency:string, originalAmount:number|null, fxApprox:boolean,
 *   merchant:string, category:string, bucket:string|null, cardId:string|null, date:string, hour:number|null}}
 */
export function parseBankSms(rawText, opts = {}) {
  const rawLatin = toLatinDigits(rawText);
  const text = rawLatin.replace(/\s+/g, ' ').trim();
  if (!text || OTP_RE.test(text)) return null;
  const claim = parseClaim(rawText, opts);
  if (claim) return claim;
  if (NOT_TX_RE.test(text) || !BANK_WORD_RE.test(text)) return null;
  const f = fields(rawLatin);
  const amt = findAmount(text);
  if (!amt) return null;

  let amount = amt.value, currency = amt.currency, originalAmount = null, fxApprox = false;
  if (currency !== 'SAR') {
    originalAmount = amt.value;
    if (amt.sarValue) { amount = amt.sarValue; }
    else {
      const rate = (opts.fx || DEFAULT_FX)[currency];
      if (!rate) return null;
      amount = Math.round(amt.value * rate * 100) / 100;
      fxApprox = currency !== 'USD';
    }
  }

  const kind = detectKind(text);
  let merchant = pick(f, /^(?:لدى|عند|المستفيد|التاجر|الجهة|Merchant|At|To|إلى|الى)$/i)
    || (kind === 'in' ? pick(f, /^(?:من|المرسل|From|Sender)$/i) : pick(f, /^(?:من|From)$/i));
  // Wallet / Apple Pay notifications: merchant is the title line, amount is on the next line
  // ("STARBUCKS\nSAR 24.00 with Al Rajhi Mada", "Apple Pay\nNOON: SAR 120.00 with …", "Refund from AMAZON\nSAR 89.00 …")
  if (!merchant) {
    const lines = rawLatin.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const amountRe = new RegExp('(?:' + CUR_RE + ')\\s*' + NUM_RE + '|' + NUM_RE + '\\s*(?:' + CUR_RE + ')', 'i');
    const generic = /^(?:apple pay|wallet|المحفظة|محفظة|ابل باي|أبل باي)$/i;
    if (lines.length >= 2 && !amountRe.test(lines[0])) {
      const title = lines[0].replace(/^(?:refund from|استرداد من|إرجاع من|ارجاع من|purchase at|شراء من|شراء لدى)\s+/i, '').trim();
      // a Messages notification is titled with the sender ("AlRajhiBank"): the shop is in the body
      if (isBankName(title) && !generic.test(title)) { /* fall through to the body below */ }
      else if (!generic.test(title) && title.length <= 50) merchant = title;
      else {
        const m = lines[1].match(new RegExp('^([^:：]{2,40})[:：]\\s*(?:' + CUR_RE + '|' + NUM_RE + ')', 'i'));
        if (m) merchant = m[1].trim();
      }
    }
  }
  if (!merchant) {
    const stop = '(?=\\s+(?:الرصيد|رصيد|بتاريخ|التاريخ|تاريخ|بطاقة|البطاقة|على|في|حساب|حسابك|balance|on|card|via|الوقت|عبر)(?:\\s|$|[:.،,])|\\s+[^\\s:：]{1,15}[:：]|\\s*[;؛]|\\s*[.،,]?\\s*$)';
    const preps = kind === 'in' ? ['من', 'from', 'المرسل:?', 'لدى', 'at'] : ['لدى', 'عند', 'at', 'في', 'إلى', 'الى', 'to', 'من'];
    for (const pr of preps) {
      const mm = text.match(new RegExp('(?:^|\\s|;)' + pr + '(?:\\s*[:：]\\s*|\\s+)([^\\n\\r]+?)' + stop, 'i'));
      if (mm && mm[1] && !/^[0-9.,\s*/:-]+$/.test(mm[1]) && !/^(?:حسابك|حساب|بطاقة|البطاقة|تاريخ)/.test(mm[1])) { merchant = mm[1]; break; }
    }
  }
  merchant = String(merchant || (kind === 'in' ? 'إيداع' : kind === 'transfer' ? 'تحويل بين حساباتك' : 'عملية بنكية'))
    .replace(new RegExp('\\s*(?:' + CUR_RE + ')?\\s*' + NUM_RE + '\\s*(?:' + CUR_RE + ')?\\s*$', 'i'), '')
    .trim().replace(/[.:،,;]+$/, '').slice(0, 40) || 'عملية بنكية';
  // a recognised shop gets its everyday name and category ("STEAMGAMES.COM 4259522" -> Steam)
  const merchantRaw = merchant;
  const shop = kind === 'out' || kind === 'in' ? recognizeMerchant(merchant) : { name: merchant, category: null };
  merchant = shop.name;

  // dividends: the company is in an "أرباح:" field ("ايداع: 4.42 ريال / أرباح: أرامكو السعودية / لفترة: الربع الثالث")
  let period = null;
  if (kind === 'in' && DIVIDEND_RE.test(text)) {
    const co = pick(f, /^(?:أرباح|ارباح|توزيعات(?: أرباح)?|الشركة|Dividend|Company)$/i)
      || (text.match(/(?:أرباح|ارباح|توزيعات)\s+(?:شركة\s+)?([^\d:،,.]{3,40}?)(?=\s+(?:لفترة|عن|للربع|بمبلغ|مبلغ|حساب|\d)|$)/i) || [])[1];
    if (co) merchant = `أرباح ${co.trim()}`;
    period = pick(f, /^(?:لفترة|الفترة|عن فترة|Period)$/i);
  }
  const invest = kind === 'transfer' ? detectInvest(text) : null;
  if (invest) merchant = invest.direction === 'to' ? `إيداع في ${invest.broker || 'محفظة الأسهم'}` : `سحب من ${invest.broker || 'محفظة الأسهم'}`;
  const ewallet = kind === 'transfer' && !invest && !detectSavings(text) ? detectEwallet(text) : null;
  if (ewallet) merchant = ewallet.direction === 'to' ? `شحن ${ewallet.name || 'المحفظة الإلكترونية'}` : `تحويل من ${ewallet.name || 'المحفظة الإلكترونية'}`;
  const category = kind === 'in' ? detectIncomeCategory(text) : kind === 'transfer' ? 'transfer' : (kind === 'out' && shop.category) || detectCategory(text + ' ' + merchant);
  let bucket = null;
  if (kind === 'out') {
    bucket = 'daily';
    if (category === 'car') bucket = 'car';
    else if (category === 'shopping' || category === 'bnpl') bucket = 'shopping';
    else if (amount >= 120) bucket = 'weekly';
  }

  const cards = opts.cards || [];
  // with no card number in the message, it's the owner's own card (never one handed to someone else)
  let cardId = kind === 'out' ? ((cards.find(c => !c.holder) || cards[0])?.id || null) : null; // deposits name an account, not a card
  const cardField = pick(f, /^(?:بطاقة|البطاقة|Card|رقم البطاقة|بطاقة مدى|بطاقة ائتمانية)$/i);
  const cm = (cardField && cardField.match(/(\d{4})(?!.*\d{4})/)) || text.match(/(?:\*|\bx{2,}|بطاقة\s*(?:رقم|مدى|ائتمانية|:)?\s*\**)(\d{4})(?!\d)/i);
  if (cm) { const c = cards.find(x => x.digits === cm[1]); if (c) cardId = c.id; }

  const dateField = pick(f, /^(?:في|التاريخ|بتاريخ|Date|On|الوقت)$/i);
  const date = (dateField && parseSmsDate(dateField, opts.today)) || parseSmsDate(text, opts.today) || opts.today || null;
  const hour = (dateField && parseSmsTime(dateField)) ?? parseSmsTime(text);
  // account number, full or masked: "***5521", "444******01" -> last digits after the mask
  const acm = text.match(/(?:حساب(?:ك)?|الحساب|account|iban|آيبان|ايبان)\s*(?:رقم|no\.?|number)?\s*[:#]?\s*(\d{0,6})[*xX•.]*\s*(\d{2,4})(?!\d)/i);
  return { kind, amount: Math.round(amount * 100) / 100, currency, originalAmount, fxApprox, merchant, category, bucket, cardId, date, hour,
    merchantRaw: merchantRaw !== merchant ? merchantRaw : undefined,
    // nothing in the name tells what the shop is: the app asks the owner once, then remembers
    needsCategory: kind === 'out' && !shop.category && category === 'other' && !/^عملية بنكية$/.test(merchant) ? true : undefined,
    loanRemaining: (() => { const m = text.match(new RegExp('(?:المبلغ المتبقي|المتبقي|المبلغ المتبقى|remaining(?: amount| balance)?)\\s*[:：]?\\s*(?:' + CUR_RE + ')?\\s*' + NUM_RE, 'i')); return m ? parseFloat(m[1].replace(/,/g, '')) : null; })(),
    balanceAfter: parseSmsBalance(text), accountDigits: acm ? acm[2] : (pick(f, /^(?:من|من حساب)$/i) || '').match(/^\**(\d{2,4})$/)?.[1] || null, payPeriod: period, invest: invest ? invest.direction : null, savings: kind === 'transfer' && !invest ? detectSavings(text) : null, ewallet: ewallet ? ewallet.direction : null, walletName: ewallet ? ewallet.name : (EWALLETS.find(([re]) => re.test(text))?.[1] || null), broker: invest ? invest.broker : null };
}

export function looksLikeTransaction(rawText) {
  const t = toLatinDigits(rawText);
  return !NOT_TX_RE.test(t) && BANK_WORD_RE.test(t) && new RegExp('(?:' + CUR_RE + '|مبلغ|amount)', 'i').test(t) && /\d/.test(t);
}

export function splitMessages(text) {
  const blocks = String(text || '').split(/\n\s*\n+/).map(s => s.trim()).filter(Boolean);
  if (blocks.length > 1) return blocks;
  const lines = String(text || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
  const amountLines = lines.filter(l => new RegExp('(?:' + CUR_RE + '|مبلغ)', 'i').test(toLatinDigits(l)));
  return amountLines.length > 1 && amountLines.length === lines.length ? lines : blocks;
}

// Stable fingerprint of a message, used to drop duplicates (same SMS sent twice).
export function smsFingerprint(rawText) {
  const s = toLatinDigits(rawText).replace(/\s+/g, ' ').trim().toLowerCase();
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = ((h2 << 5) + h2 + c) >>> 0;
  }
  return h1.toString(36) + h2.toString(36) + s.length.toString(36);
}

// ---------- Bills, overdue reminders and fines ("مطالبات") ----------
// These are amounts owed, not money spent: they go to a "due" list until a payment arrives.
const CLAIM_RE = /overdue|is due|payment is required|due date|outstanding (?:amount|balance)|pay now|متأخر|متأخرة|المتأخرة|مستحق|مستحقة|المستحقة|استحقاق|نود تذكيرك|تذكير بالسداد|تذكيرك بالسداد|يرجى السداد|الرجاء السداد|سدد دفعتك|ادفع الحين|ادفع الآن|قيد مخالفة|مخالفة مرورية|رقم المخالفة|صدرت فاتورة|صدور فاتورة|بصدور فاتورة|فاتورة جديدة|فاتورتك الجديدة|فاتورتك لشهر|سدّد فاتورتك خلال|سدد فاتورتك خلال|new bill|bill (?:is )?issued/i;
const PAID_RE = /تم (?:سداد|السداد|الدفع|دفع|خصم|استلام|شراء)|تم بنجاح|شكرا(?:ً)? (?:لسداد|لدفع)|paid successfully|payment (?:received|successful)|thank you for (?:your )?payment|purchase|شراء عبر|عملية شراء/i;

export const ISSUERS = [
  { name: 'STC Bank', re: /stc ?banks?|اس تي سي بنك|إس تي سي بنك/i, pay: /stc ?bank|stc pay|اس تي سي/i },
  { name: 'زين', re: /zain|زين/i, pay: /zain|زين/i },
  { name: 'موبايلي', re: /mobily|موبايلي/i, pay: /mobily|موبايلي/i },
  { name: 'STC', re: /\bstc\b|اس تي سي|إس تي سي/i, pay: /\bstc\b|اس تي سي|سوا/i },
  { name: 'تمارا', re: /tamara|تمارا/i, pay: /tamara|تمارا/i },
  { name: 'تابي', re: /tabby|تابي/i, pay: /tabby|تابي/i },
  { name: 'مخالفة مرورية', re: /مخالفة|ساهر|efaa|إيفاء|ايفاء/i, pay: /مخالف|efaa|إيفاء|ايفاء|sadad|سداد/i },
  { name: 'الكهرباء', re: /الكهرباء|\bsec\b|saudi electricity/i, pay: /كهرباء|\bsec\b|electric/i },
  { name: 'المياه', re: /المياه|\bnwc\b/i, pay: /مياه|\bnwc\b|water/i },
  { name: 'قسط تمويل', re: /تمويل|financing|installment|قسط/i, pay: /تمويل|financ|installment|قسط/i },
];

export function parseClaim(rawText, opts = {}) {
  const rawLatin = toLatinDigits(rawText);
  const text = rawLatin.replace(/\s+/g, ' ').trim();
  if (!CLAIM_RE.test(text) || PAID_RE.test(text)) return null;
  const amt = findAmount(text.replace(/https?:\/\/\S+/g, ' '));
  if (!amt || amt.currency !== 'SAR') return null;
  const issuer = ISSUERS.find(i => i.re.test(text))?.name || 'مطالبة';
  const refM = rawLatin.replace(/https?:\/\/\S+/g, ' ').match(/(?:\bno\.?|number|رقم(?: المخالفة| الحساب| الفاتورة| العقد)?|account)\s*[:#(\s]*\s*([A-Z0-9]{6,20})/i);
  const dueM = text.match(/(?:تاريخ استحقاق[^0-9]{0,20}|استحقاق[^0-9]{0,20}|due(?: date)?[^0-9]{0,15})((?:20\d{2}[-\/.]\d{1,2}[-\/.]\d{1,2})|(?:\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4}))/i);
  const overdue = /overdue|متأخر|المتأخرة|متأخرة/i.test(text);
  const disc = text.match(/تخفيض[^%]{0,40}?(\d{1,2})\s*%|(\d{1,2})\s*%\s*(?:discount|تخفيض)/i);
  return {
    kind: 'claim', amount: Math.round(amt.value * 100) / 100, currency: 'SAR', originalAmount: null, fxApprox: false,
    merchant: issuer, issuer, ref: refM ? refM[1] : null,
    dueDate: dueM ? parseSmsDate(dueM[1]) : null, overdue,
    note: disc ? `خصم ${disc[1] || disc[2]}% لو سددت مبكراً` : null,
    category: 'claim', bucket: null, cardId: null, date: opts.today || null, hour: null, status: 'open',
  };
}

/** Same bill sent again (a reminder) should update the existing entry, not add another. */
export function claimKey(c) {
  return 'claim:' + [c.issuer, c.ref || '', c.dueDate || '', c.ref || c.dueDate ? '' : c.amount].join('|').toLowerCase();
}

/** Does this payment settle that open claim? Same issuer name in the payment, amount within 2 SAR. */
export function claimMatchesPayment(claim, payment, rawText = '') {
  if (!claim || claim.status !== 'open' || !payment || payment.kind !== 'out') return false;
  const issuer = ISSUERS.find(i => i.name === claim.issuer);
  const hay = `${payment.merchant || ''} ${rawText}`;
  return !!issuer && issuer.pay.test(hay) && Math.abs(Number(claim.amount) - Number(payment.amount)) <= 2;
}
