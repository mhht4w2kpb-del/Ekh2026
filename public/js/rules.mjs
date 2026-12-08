// After a message is read, decide where the money belongs using the user's own setup:
//  1. "remember this shop" rules the user saved,
//  2. fixed monthly obligations (a phone bill paid today must not eat the daily allowance),
//  3. bill / installment payments in general.
// Shared by the page and the inbox function so a message lands in the same place either way.

import { ISSUERS } from './parser.mjs';
import { isBankName } from './merchant.mjs';
/** A shop name worth remembering: not empty, not the bank's own name, not the "unknown shop" placeholder. */
export const isShopKey = s => !!s && !isBankName(s) && !/^عملية بنكية$/.test(String(s).trim());

const BILL_RE = /سداد|فاتورة|فواتير|sadad|bill ?payment|\bbill\b|قسط|أقساط|اقساط|تمويل|قرض|installment|financing|loan/i;
const UTILITY_RE = /\bstc\b|اس تي سي|زين|zain|موبايلي|mobily|سوا|الكهرباء|كهرباء|\bsec\b|المياه|\bnwc\b|فايبر|انترنت|إنترنت|internet/i;

// words in an obligation's name -> words that show up in the payment message
const SYNONYMS = [
  [/جوال|موبايل|هاتف|اتصالات/, /\bstc\b|اس تي سي|زين|zain|موبايلي|mobily|سوا|جوال|اتصالات/i],
  [/انترنت|إنترنت|فايبر|نت\b/, /\bstc\b|زين|zain|موبايلي|mobily|فايبر|internet|انترنت|إنترنت|سلام|salam/i],
  [/قرض|تمويل|قسط/, /تمويل|قرض|قسط|financ|installment|loan/i],
  [/كهرباء/, /كهرباء|\bsec\b|electric/i],
  [/مياه|ماء/, /مياه|\bnwc\b|water/i],
  [/نادي|جيم/, /نادي|gym|fitness|فتنس/i],
  [/إيجار|ايجار|سكن/, /إيجار|ايجار|ejar|rent/i],
];

// filling up at a station: counts against a petrol obligation, not the car reserve or the daily allowance
const FUEL_RE = /aldrees|الدريس|sasco|ساسكو|\bnaft\b|نفط|محطة|محطه|petrol|fuel|بنزين|وقود|محروقات|gas station|\bwafi\b|وافي|المحيسن|almuhaisen|\bpetro ?app\b/i;
const FUEL_OB_RE = /بنزين|وقود|محروقات|fuel|petrol/i;

// terminal / branch numbers vary between messages from the same shop, so they're not part of the key
/** Which pocket a category normally comes out of; others keep what the amount decided (daily / weekly). */
export function bucketForCategory(category, current) {
  if (category === 'car') return 'car';
  if (category === 'shopping' || category === 'bnpl') return 'shopping';
  return current === 'car' || current === 'shopping' ? 'daily' : current;
}

export const normMerchant = m => String(m || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/(?:^|\s)\d{3,}(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

function nameMatches(obName, text) {
  const n = String(obName || '');
  for (const [nameRe, textRe] of SYNONYMS) if (nameRe.test(n) && textRe.test(text)) return true;
  // any meaningful word of the obligation's own name appearing in the message
  return n.split(/\s+/).filter(w => w.length >= 3 && !/فاتورة|اشتراك|قيمة/.test(w)).some(w => text.includes(w));
}

/**
 * @param {object} p   parsed transaction (from parseBankSms)
 * @param {{obligations?: any[], merchantRules?: Record<string, {bucket?: string, category?: string}>}} settings
 * @param {string} rawText
 */
export function applyRules(p, settings = {}, rawText = '') {
  // "STC PAY" is both a wallet and the phone company's payment page: a top-up for the exact
  // amount of a fixed bill is the bill being paid
  if (p && p.kind === 'transfer' && p.ewallet === 'to') {
    const ob = (settings.obligations || []).find(o => Math.abs((Number(o.amount) || 0) - (Number(p.amount) || 0)) <= 0.01);
    if (!ob) return p;
    p = { ...p, kind: 'out', ewallet: null, bucket: 'daily', category: 'other', merchant: p.walletName || p.merchant };
  }
  if (!p || p.kind !== 'out') return p;
  // a card held by someone else (driver, coffee man): their spending, not the owner's bills or rules
  if ((settings.cards || []).some(c => c.id === p.cardId && c.holder)) return p;
  const rules = settings.merchantRules || {};
  const rule = (isShopKey(p.merchant) && rules[normMerchant(p.merchant)]) || (isShopKey(p.merchantRaw) && rules[normMerchant(p.merchantRaw)]);
  if (rule) return { ...p, merchant: rule.name || p.merchant, merchantRaw: p.merchantRaw || (rule.name && rule.name !== p.merchant ? p.merchant : undefined),
    bucket: rule.bucket || bucketForCategory(rule.category, p.bucket), category: rule.category || p.category, needsCategory: undefined, rule: true };

  const text = `${rawText} ${p.merchant}`;
  const amount = Number(p.amount) || 0;
  const fuelOb = FUEL_RE.test(text) && !/صيانة|زيت|كفرات|غسيل|تأمين/.test(text) && (settings.obligations || []).find(o => FUEL_OB_RE.test(o.name || ''));
  if (fuelOb) return { ...p, bucket: 'fixed', category: 'car', obligationId: fuelOb.id };
  const unpaidFirst = [...(settings.obligations || [])].sort((a, b) => (a.paid ? 1 : 0) - (b.paid ? 1 : 0));
  const hit = unpaidFirst.find(o => {
    const diff = Math.abs((Number(o.amount) || 0) - amount);
    if (diff <= 0.01) return true;                                   // exact to the halala: 300.45
    return diff <= Math.max(2, (Number(o.amount) || 0) * 0.02) && (nameMatches(o.name, text) || BILL_RE.test(text));
  });
  if (hit) {
    return { ...p, bucket: 'fixed', category: 'bills', obligationId: hit.id,
      merchant: /^عملية بنكية$/.test(p.merchant) ? hit.name : p.merchant };
  }
  if (BILL_RE.test(text) && (UTILITY_RE.test(text) || /قسط|تمويل|قرض|installment|financ|loan/i.test(text))) {
    const issuer = ISSUERS.find(i => i.re.test(text))?.name;
    return { ...p, bucket: 'fixed', category: 'bills', merchant: /^عملية بنكية$/.test(p.merchant) && issuer ? `سداد ${issuer}` : p.merchant };
  }
  return p;
}
