// Sale seasons in Saudi Arabia, and a price history per wished-for item that tells a real discount
// from a fake one ("was 1,500, now 1,000" when it was 1,000 all along). Pure functions, shared with tests.
import { keyOf, parseKey, addDays } from './period.mjs';

const hijri = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { month: 'numeric', day: 'numeric' });
function hijriParts(d) {
  const p = Object.fromEntries(hijri.formatToParts(d).map(x => [x.type, x.value]));
  return { m: Number(p.month), d: Number(p.day) };
}
/** First Gregorian date in `year` (and early next year) that falls on Hijri month/day. */
function findHijri(year, month, day) {
  for (let d = new Date(year, 0, 1); d.getFullYear() <= year; d = addDays(d, 1)) {
    const h = hijriParts(d);
    if (h.m === month && h.d === day) return d;
  }
  return null;
}
function lastWeekday(year, month, weekday) {
  let d = new Date(year, month + 1, 0);
  while (d.getDay() !== weekday) d = addDays(d, -1);
  return d;
}

/** Sale windows for a Gregorian year: [{key, name, start, end, tip}] with start/end as 'YYYY-MM-DD'. */
export function saleSeasons(year) {
  const out = [];
  const add = (key, name, start, end, tip) => start && out.push({ key, name, start: keyOf(start), end: keyOf(end), tip });
  add('founding', 'يوم التأسيس', new Date(year, 1, 18), new Date(year, 1, 24), 'تخفيضات الإلكترونيات والأزياء، غالباً أقل من الجمعة البيضاء.');
  const ramadan = findHijri(year, 9, 1);
  if (ramadan) add('ramadan', 'تخفيضات رمضان', addDays(ramadan, -10), addDays(ramadan, 10), 'المواد الغذائية والأجهزة المنزلية.');
  const fitr = findHijri(year, 10, 1);
  if (fitr) add('fitr', 'تخفيضات عيد الفطر', addDays(fitr, -12), addDays(fitr, 3), 'الملابس والعطور والهدايا.');
  const adha = findHijri(year, 12, 10);
  if (adha) add('adha', 'تخفيضات عيد الأضحى', addDays(adha, -8), addDays(adha, 3), 'الملابس والسفر.');
  add('school', 'العودة للمدارس', new Date(year, 7, 10), new Date(year, 8, 5), 'اللابتوبات والأجهزة اللوحية.');
  add('national', 'اليوم الوطني', new Date(year, 8, 15), new Date(year, 8, 30), 'من أقوى المواسم في الإلكترونيات والجوالات.');
  add('1111', 'تخفيضات 11.11', new Date(year, 10, 9), new Date(year, 10, 12), 'المتاجر الإلكترونية (نون، أمازون، شي إن).');
  const wf = lastWeekday(year, 10, 5);
  add('white', 'الجمعة البيضاء', addDays(wf, -9), addDays(wf, 3), 'أكبر موسم في السنة، وأكثر موسم فيه تخفيضات وهمية.');
  add('yearend', 'تصفيات نهاية السنة', new Date(year, 11, 20), new Date(year + 1, 0, 5), 'تصفية موديلات السنة.');
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** What to tell the user today: a season on now, or one starting within `prepDays`. */
export function seasonAlert(todayKey, prepDays = 21) {
  const y = Number(todayKey.slice(0, 4));
  const all = [...saleSeasons(y - 1), ...saleSeasons(y), ...saleSeasons(y + 1)].filter(s => s.end >= todayKey);
  all.sort((a, b) => a.start.localeCompare(b.start));
  const now = all.find(s => s.start <= todayKey && s.end >= todayKey);
  const next = all.find(s => s.start > todayKey);
  const days = k => Math.round((parseKey(k) - parseKey(todayKey)) / 864e5);
  return {
    now: now ? { ...now, daysLeft: days(now.end) } : null,
    next: next ? { ...next, inDays: days(next.start), soon: days(next.start) <= prepDays } : null,
    upcoming: all.filter(s => s.start > todayKey).slice(0, 4).map(s => ({ ...s, inDays: days(s.start) })),
  };
}

const median = a => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };

/**
 * Is today's price a real discount? `prices` is [{date:'YYYY-MM-DD', price}] (any order).
 * `claimedWas` is the "before" price the shop shows, if any.
 * The reference is the usual price over the 90 days before the last 7 (shops often raise prices
 * just before a sale, so those days are left out of the reference and checked on their own).
 */
export function priceVerdict(prices, claimedWas = null) {
  const list = (prices || []).filter(p => p && p.date && Number(p.price) > 0).map(p => ({ date: p.date, price: Number(p.price) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!list.length) return { level: 'none', text: 'سجّل السعر الحين، وكرر كل كم يوم عشان نعرف سعره الطبيعي.' };
  const cur = list[list.length - 1];
  const lowest = Math.min(...list.map(p => p.price));
  const curD = parseKey(cur.date);
  const before = list.filter(p => { const d = (curD - parseKey(p.date)) / 864e5; return d >= 7 && d <= 97; });
  const recent = list.filter(p => { const d = (curD - parseKey(p.date)) / 864e5; return d > 0 && d < 7; });
  const out = { current: cur.price, lowest, level: 'unknown', text: '', notes: [] };
  if (claimedWas && before.length && claimedWas > Math.max(...before.map(p => p.price)) * 1.05) {
    out.notes.push(`السعر "قبل الخصم" المكتوب ${claimedWas} أعلى من أي سعر شفناه (أعلى سعر ${Math.max(...before.map(p => p.price))}).`);
  }
  if (!before.length) {
    out.level = 'unknown';
    out.text = list.length > 1 ? `أقل سعر سجلته ${lowest}. نحتاج أسعار من أسبوع وأكثر قبل عشان نحكم.` : 'سعر واحد بس، سجّل السعر مرة ثانية بعد أسبوع.';
    if (claimedWas && claimedWas > cur.price) out.text += ` المتجر يقول كان ${claimedWas}، ما نقدر نتأكد للحين.`;
    return out;
  }
  const base = median(before.map(p => p.price));
  out.base = base;
  const raised = recent.length && Math.max(...recent.map(p => p.price)) > base * 1.05;
  if (raised) out.notes.push(`السعر ارتفع لـ ${Math.max(...recent.map(p => p.price))} قبل التخفيض بأيام.`);
  const off = (base - cur.price) / base;
  const pct = Math.round(off * 100);
  if (off >= 0.1) { out.level = 'real'; out.text = `تخفيض حقيقي ${pct}%: سعره الطبيعي ${base} والحين ${cur.price}.`; }
  else if (off >= 0.03) { out.level = 'small'; out.text = `تخفيض بسيط ${pct}% عن سعره الطبيعي ${base}.`; }
  else if (off > -0.03) { out.level = 'fake'; out.text = `مو تخفيض: نفس سعره الطبيعي ${base}.`; }
  else { out.level = 'fake'; out.text = `أغلى من سعره الطبيعي (${base}) بـ ${-pct}%.`; }
  if (out.notes.length && out.level !== 'real') out.level = 'fake';
  if (cur.price > lowest) out.notes.push(`أقل سعر سجلته ${lowest}.`);
  return out;
}
