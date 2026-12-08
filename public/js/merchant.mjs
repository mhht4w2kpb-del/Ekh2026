// Turns what the bank writes after "لدى:" into a shop name a person recognises, with a category.
//   "STEAMGAMES.COM 4259522"      -> Steam (ألعاب واشتراكات)
//   "JAHEZ INTERNATIONAL RIYADH"  -> جاهز (توصيل ومطاعم)
//   "ALDREES 4512"                -> الدريس (سيارة)
// Unknown shops are cleaned (terminal numbers, city and country codes removed) and kept as written.

// [pattern on the cleaned upper-case text, Arabic display name, category key]
const KNOWN = [
  // delivery & restaurants
  [/\bJAHEZ\b|جاهز/, 'جاهز', 'delivery'], [/HUNGER ?STATION|هنقرستيشن/, 'هنقرستيشن', 'delivery'], [/\bKEETA\b|كيتا/, 'كيتا', 'delivery'],
  [/MRSOOL|مرسول/, 'مرسول', 'delivery'], [/\bTO ?YOU\b|TOYOU/, 'تويو', 'delivery'], [/\bNINJA\b|نينجا/, 'نينجا', 'delivery'],
  [/THE ?CHEFZ|ذا شفز/, 'ذا شفز', 'delivery'], [/CAREEM ?(?:FOOD|NOW)/, 'كريم فود', 'delivery'],
  [/AL ?BAIK|البيك/, 'البيك', 'delivery'], [/MC ?DONALD|ماكدونالدز/, 'ماكدونالدز', 'delivery'], [/\bKFC\b/, 'كنتاكي', 'delivery'],
  [/\bKUDU\b|كودو/, 'كودو', 'delivery'], [/\bHERFY\b|هرفي/, 'هرفي', 'delivery'], [/BURGER ?KING/, 'برجر كنج', 'delivery'],
  [/HAMBURGINI|همبرقيني/, 'همبرقيني', 'delivery'], [/PIZZA ?HUT/, 'بيتزا هت', 'delivery'], [/DOMINO/, 'دومينوز', 'delivery'],
  [/MAESTRO ?PIZZA/, 'مايسترو بيتزا', 'delivery'], [/ROMANSIAH|الرومانسية/, 'الرومانسية', 'delivery'], [/SHAWARMER|شاورمر/, 'شاورمر', 'delivery'],
  [/SUBWAY/, 'صب واي', 'delivery'], [/SHAKE ?SHACK/, 'شيك شاك', 'delivery'], [/FIVE ?GUYS/, 'فايف قايز', 'delivery'],
  // coffee
  [/STARBUCKS|ستاربكس/, 'ستاربكس', 'coffee'], [/\bBARNS\b|بارنز/, 'بارنز', 'coffee'], [/HALF ?MILLION|هاف مليون/, 'هاف مليون', 'coffee'],
  [/DUNKIN|دانكن/, 'دانكن', 'coffee'], [/TIM ?HORTON/, 'تيم هورتنز', 'coffee'], [/DR\.? ?CAFE|دكتور كيف/, 'د.كيف', 'coffee'],
  [/KYAN|كيان/, 'كيان', 'coffee'], [/BREW ?92|برو ?92/, 'برو 92', 'coffee'], [/JOFFREY/, 'جوفريز', 'coffee'], [/COSTA/, 'كوستا', 'coffee'],
  [/OVERDOSE|اوفر دوز/, 'أوفردوز', 'coffee'], [/\bELEVEN\b|ايليفن/, 'إيليفن', 'coffee'],
  // groceries & shopping
  [/PANDA|بنده/, 'بنده', 'shopping'], [/DANUBE|الدانوب/, 'الدانوب', 'shopping'], [/OTHAIM|العثيم/, 'العثيم', 'shopping'],
  [/TAMIMI|التميمي/, 'التميمي', 'shopping'], [/\bLULU\b|لولو/, 'لولو', 'shopping'], [/CARREFOUR|كارفور/, 'كارفور', 'shopping'],
  [/NESTO|نستو/, 'نستو', 'shopping'], [/FARM ?SUPER|أسواق المزرعة/, 'أسواق المزرعة', 'shopping'],
  [/JARIR|جرير/, 'جرير', 'shopping'], [/\bEXTRA\b|اكسترا|إكسترا/, 'إكسترا', 'shopping'], [/\bNOON\b|نون/, 'نون', 'shopping'],
  [/AMAZON|AMZN|أمازون|امازون/, 'أمازون', 'shopping'], [/SHEIN|شي ان/, 'شي إن', 'shopping'], [/NAMSHI|نمشي/, 'نمشي', 'shopping'],
  [/IKEA|ايكيا/, 'ايكيا', 'shopping'], [/CENTRE ?POINT|سنتربوينت/, 'سنتربوينت', 'shopping'], [/\bH ?& ?M\b/, 'H&M', 'shopping'],
  [/\bZARA\b/, 'زارا', 'shopping'], [/NAHDI|النهدي/, 'النهدي', 'shopping'], [/DAWAA|الدواء/, 'صيدلية الدواء', 'shopping'],
  [/TROYAL|ترويال/, 'ترويال', 'shopping'], [/SACO|ساكو/, 'ساكو', 'shopping'], [/APPLE ?STORE/, 'Apple Store', 'shopping'],
  // car
  [/ALDREES|الدريس/, 'الدريس', 'car'], [/SASCO|ساسكو/, 'ساسكو', 'car'], [/\bNAFT\b|نفط/, 'نفط', 'car'], [/PETROMIN|بترومين/, 'بترومين', 'car'],
  [/AL ?MUHAISEN|المحيسن/, 'المحيسن', 'car'], [/\bWAFI\b|وافي/, 'وافي', 'car'], [/TASJEEL|تسجيل/, 'تسجيل (فحص)', 'car'], [/NAJM|نجم/, 'نجم', 'car'],
  // buy now pay later
  [/TABBY|تابي/, 'تابي', 'bnpl'], [/TAMARA|تمارا/, 'تمارا', 'bnpl'],
  // subscriptions, games, apps
  [/STEAM ?GAMES|STEAMPOWERED|\bSTEAM\b/, 'Steam', 'other'], [/PLAYSTATION|\bPSN\b|SONY ?INTERACTIVE/, 'PlayStation', 'other'],
  [/XBOX|MICROSOFT ?\*?XBOX/, 'Xbox', 'other'], [/NINTENDO/, 'Nintendo', 'other'], [/APPLE\.COM\/BILL|APPLE\.COM|ITUNES/, 'Apple (اشتراكات)', 'other'],
  [/GOOGLE ?\*|GOOGLE ?PLAY|GOOGLE ?ONE/, 'Google', 'other'], [/NETFLIX/, 'Netflix', 'other'], [/SHAHID|شاهد/, 'شاهد', 'other'],
  [/SPOTIFY/, 'Spotify', 'other'], [/ANGHAMI|أنغامي/, 'أنغامي', 'other'], [/ANTHROPIC|CLAUDE/, 'Claude', 'other'], [/OPENAI|CHATGPT/, 'ChatGPT', 'other'],
  [/YOUTUBE/, 'YouTube', 'other'], [/DISNEY/, 'Disney+', 'other'], [/OSN/, 'OSN+', 'other'],
  // transport
  [/CAREEM/, 'كريم', 'other'], [/\bUBER\b/, 'أوبر', 'other'], [/\bBOLT\b/, 'بولت', 'other'], [/JEENY|جيني/, 'جيني', 'other'],
  [/SAUDIA|السعودية للطيران/, 'الخطوط السعودية', 'other'], [/FLYNAS|طيران ناس/, 'طيران ناس', 'other'], [/FLYADEAL|طيران أديل/, 'طيران أديل', 'other'],
];

// a bank or wallet name in that spot is the sender, not the shop
const BANK_NAME_RE = /^(?:AL ?RAJHI ?(?:BANK)?|ALRAJHIBANK|ALRAJHICPTL|SNB|ALAHLI|ALINMA ?(?:BANK)?|RIYAD ?BANK|SAB|SABB|ANB|BSF|BANK ?ALBILAD|ALJAZIRA|STC ?BANK|D360|APPLE ?PAY|WALLET|MADA)$/i;

const CITY_RE = /\s+(?:RIYADH|RIYAD|JEDDAH|JEDDA|MAKKAH|MECCA|MADINAH|MEDINA|DAMMAM|KHOBAR|AL ?KHOBAR|DHAHRAN|TABUK|ABHA|HAIL|BURAIDAH|QASSIM|TAIF|JUBAIL|YANBU|NAJRAN|JAZAN|KHAMIS ?MUSHAIT|AL ?AHSA|HOFUF|SA|SAU|KSA|SAUDI ?ARABIA|LTD|LLC|CO|COMPANY|EST|INTL|INTERNATIONAL|TRADING)\.?$/i;

// Unknown shops are classified from words in their name ("مطعم الريف" -> restaurants). Order matters:
// "مغسلة سيارات" is the car, before "مغسلة" (laundry).
const WORDS = [
  ['car', /محطة|محطات|station|petrol|fuel|وقود|بنزين|car ?wash|مغسلة سيارات|غسيل سيارات|tyre|tire|كفرات|إطارات|اطارات|auto ?(?:parts|service|center)|قطع غيار|spare ?parts|ورشة|workshop|زيوت|lube|parking|مواقف|تأمين سيارات|car ?insurance/i],
  ['coffee', /coffee|caf[eé]|كوفي|قهوة|كافيه|كافي|مقهى|roast(?:ery|ers)?|روستري|محمصة|espresso|إسبريسو/i],
  ['delivery', /مطعم|مطاعم|restaurant|resto|grill|جريل|مشويات|شاورما|shawarma|burger|برجر|برقر|pizza|بيتزا|kitchen|مطبخ|broast|بروست|مندي|mandi|كبسة|فطائر|fatayer|حلويات|sweets|bakery|مخبز|مخابز|bakeries|juice|عصير|عصائر|ice ?cream|آيس ?كريم|donut|دونات|sushi|سوشي|chicken|دجاج|فلافل|falafel|food|فود/i],
  ['shopping', /market|ماركت|سوبر|super|hyper|هايبر|بقالة|بقالات|grocery|groceries|تموينات|mini ?mart|mall|مول|store|متجر|fashion|أزياء|ازياء|shoes|أحذية|احذية|perfume|عطور|عطورات|pharmacy|صيدلية|صيدليات|electronics|إلكترونيات|الكترونيات|جوالات|mobiles|furniture|أثاث|اثاث|مفروشات|مكتبة|library|toys|optic|نظارات|بصريات|ذهب|gold|مجوهرات|jewel|خياط|tailor|قماش/i],
  ['other', /salon|صالون|حلاق|barber|laundry|مغسلة|clinic|عيادة|عيادات|hospital|مستشفى|dental|أسنان|اسنان|medical|طبي|gym|نادي|fitness|hotel|فندق|شقق|cinema|سينما|vox|muvi|school|مدرسة|university|جامعة|تعليم|training/i],
];
/** True for a bank's or wallet's own name, e.g. the sender shown as a notification's title. */
export const isBankName = s => BANK_NAME_RE.test(String(s || '').replace(/\s+/g, ' ').trim());
export function classifyByWords(name) {
  const s = String(name || '');
  for (const [category, re] of WORDS) if (re.test(s)) return category;
  return null;
}

/** Clean a raw shop field and recognise well-known shops. Returns {name, category|null, known, guessed}. */
export function recognizeMerchant(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s || /^عملية بنكية$/.test(s)) return { name: s || 'عملية بنكية', category: null, known: false };
  if (BANK_NAME_RE.test(s)) return { name: 'عملية بنكية', category: null, known: false };
  const up = s.toUpperCase();
  for (const [re, name, category] of KNOWN) if (re.test(up) || re.test(s)) return { name, category, known: true };
  // drop terminal / store numbers and trailing city or company words: "SOME SHOP 0042 RIYADH SA" -> "SOME SHOP"
  let prev;
  do {
    prev = s;
    s = s.replace(/\s*[#*]?\s*\d{3,}\s*$/, '').replace(CITY_RE, '').replace(/[\s*#\-_.,]+$/, '').trim();
  } while (s !== prev && s.length > 2);
  s = s.replace(/^(?:SQ \*|SP \*|PAYPAL \*|PP\*|POS )/i, '').trim();
  // TITLE CASE for shouting Latin names, Arabic untouched
  if (/^[A-Z0-9 &'.\-]+$/.test(s) && s.length > 3) s = s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
  const guess = classifyByWords(raw) || classifyByWords(s);
  return { name: s.slice(0, 40) || String(raw).slice(0, 40), category: guess, known: false, guessed: !!guess };
}
