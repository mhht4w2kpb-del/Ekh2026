import { MONTHS_AR, PERIOD_LABELS, keyOf, parseKey, addDays, monthDate, payDate, fmtDate, inWindow, computeWindow } from './period.mjs';
import { computeDailySurplus } from './surplus.mjs';
import { computeBalances, accountOf, transferSides, ACCOUNT_TYPES, findTransferPairs } from './accounts.mjs';
import { applyRules, normMerchant, bucketForCategory, isShopKey } from './rules.mjs';
import { seasonAlert, priceVerdict } from './deals.mjs';
import { recognizeMerchant } from './merchant.mjs';
import { detectSubscriptions, monthlySubscriptionCost, subKey } from './subscriptions.mjs';
import { forecast, dailyPace, unusual, priceChanges, BNPL_RE, bnplProvider, bnplUnplanned, bnplStatus, bnplMatch, zakat, SEASON_DEFAULTS, seasonPlan, weekSummary, matchRefunds } from './smart.mjs';
import { catStyle, dayLine, clock, txHour, creditStatus, sameTimeChange, groupBy, greeting, periodReport, loansSummary } from './lux.mjs';
import { BUDGET_TYPES, budgetOfTx, generalTransactions, budgetBalance, summarize, archiveByMonth } from './budgets.mjs';
import { parseBankSms, looksLikeTransaction, splitMessages as splitSms, smsFingerprint, toLatinDigits, detectCategory, detectIncomeCategory, parseSmsDate, DEFAULT_FX, claimKey, claimMatchesPayment } from './parser.mjs';
const STORAGE_KEY = 'my_smart_budget_v4';

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const DEFAULT_STATE = {
  salary: 0,
  obligations: [],
  tempObligations: [],
  cards: [
    { id: 'c_main', name: 'بطاقتي', digits: '0000', limit: 3000 }
  ],
  categoryBudgets: {
    coffee: { label: 'المقاهي', limit: 300 },
    delivery: { label: 'التوصيل والمطاعم', limit: 600 },
    shopping: { label: 'التسوّق', limit: 500 },
    bnpl: { label: 'تابي وتمارا', limit: 300 },
    car: { label: 'السيارة والصيانة', limit: 300 },
    other: { label: 'أخرى', limit: 400 }
  },
  plan: {
    dailyLimit: 50, weeklyLimit: 200, shoppingMonthly: 300, carMonthly: 300, occasionsMonthly: 200,
    emergencyMonthly: 300, emergencyGoal: 10000, emergencyBoost: 'none', rolloverMode: 'shopping', recoveryDays: 10,
    periodType: 'monthly', salaryDay: 27, weekStart: 0, yearStartMonth: 0, customStart: '', customEnd: ''
  },
  shoppingBonusFromDaily: 0,
  tomorrowBonusFromDaily: 0,
  rolloverDates: [],
  goals: [],
  extraIncomes: [],
  transactions: [],
  archives: [],
  _savedAt: 0,
  _settingsAt: 0
};

const INCOME_CATS = {
  in_salary: 'راتب',
  in_transfer: 'حوالة واردة',
  in_refund: 'استرداد',
  in_dividend: 'توزيعات أرباح أسهم',
  in_loan: 'سلفة استلمتها (دين عليك)',
  in_loan_back: 'سلفة رجعت لك',
  in_other: 'إيداع آخر'
};

const SMART_GOAL_BENCHMARKS = {
  mahr: { name: 'مهر وتكاليف زواج', amount: 100000, months: 36, type: 'event', hint: 'النطاق التقديري الشائع في السعودية: 80,000 – 150,000 ر.س (المهر + تجهيزات أساسية)' },
  study: { name: 'دراسة / ماجستير أو دبلوم', amount: 40000, months: 18, type: 'study', hint: 'النطاق التقديري الشائع: 25,000 – 65,000 ر.س للماجستير التنفيذي أو الدبلوم المهني' },
  travel: { name: 'سفرة دولية', amount: 12000, months: 8, type: 'travel', hint: 'النطاق التقديري الشائع: 8,000 – 18,000 ر.س (تذاكر + سكن + مصروف يومي)' },
  car_down: { name: 'دفعة أولى سيارة', amount: 25000, months: 14, type: 'custom', hint: 'النطاق التقديري الشائع: 20,000 – 40,000 ر.س كدفعة أولى مريحة' },
};
let activeSmartGoalType = 'event';

const GOAL_TYPE_META = {
  debt: { label: 'دين / فاتورة', badge: 'bg-rose-500/20 text-rose-300', bar: '#f43f5e' },
  event: { label: 'مناسبة / زواج', badge: 'bg-pink-500/20 text-pink-300', bar: '#ec4899' },
  travel: { label: 'سفرة', badge: 'bg-sky-500/20 text-sky-300', bar: '#0ea5e9' },
  study: { label: 'دراسة / دورة', badge: 'bg-indigo-500/20 text-indigo-300', bar: '#818cf8' },
  custom: { label: 'هدف إضافي', badge: 'bg-emerald-500/20 text-emerald-300', bar: '#10b981' },
  lent: { label: 'سلفة لك عند شخص', badge: 'bg-amber-500/20 text-amber-200', bar: '#f59e0b' }
};
const EXTRA_TARGET_LABELS = { debts: 'سداد الديون والأهداف', emergency: 'كاش الطوارئ', savings: 'الادخار', occasions: 'صندوق المناسبات', shopping: 'صندوق المشتريات', cycle: 'دخل الفترة' };
const BUCKET_META = {
  daily: { label: 'المصروف اليومي', color: '#3b82f6', badge: 'bg-blue-500/15 text-blue-300' },
  weekly: { label: 'الأسبوعي الداعم', color: '#f59e0b', badge: 'bg-amber-500/15 text-amber-300' },
  shopping: { label: 'صندوق المشتريات', color: '#a855f7', badge: 'bg-purple-500/15 text-purple-300' },
  car: { label: 'احتياط السيارة (صيانة وتأمين)', color: '#0ea5e9', badge: 'bg-sky-500/15 text-sky-300' },
  occasions: { label: 'المناسبات والعزائم', color: '#ec4899', badge: 'bg-pink-500/15 text-pink-300' },
  emergency: { label: 'كاش الطوارئ', color: '#14b8a6', badge: 'bg-teal-500/15 text-teal-300' },
  fixed: { label: 'التزامات ثابتة', color: '#64748b', badge: 'bg-slate-500/25 text-slate-200' }
};
// out categories that are not budget categories (fixed bills are already in the obligations)
const EXTRA_OUT_CATS = { bills: 'فواتير والتزامات' };
const catLabel = k => state.categoryBudgets[k]?.label || EXTRA_OUT_CATS[k] || 'أخرى';
const outCategoryEntries = () => [...Object.entries(state.categoryBudgets).map(([k, c]) => [k, c.label]), ...Object.entries(EXTRA_OUT_CATS)];
const TEMP_TYPE_META = {
  ania: { label: 'عانية', badge: 'bg-pink-500/20 text-pink-300', usesReserve: true },
  azooma: { label: 'عزومة', badge: 'bg-rose-500/20 text-rose-300', usesReserve: true },
  gift: { label: 'شرهة / هدية', badge: 'bg-fuchsia-500/20 text-fuchsia-300', usesReserve: true },
  sulfa: { label: 'سلفة', badge: 'bg-amber-500/20 text-amber-300', usesReserve: false },
  temp: { label: 'التزام مؤقت', badge: 'bg-slate-500/25 text-slate-200', usesReserve: false }
};

// ---------- State ----------
function normalizeState(parsed) {
  const s = {
    ...structuredClone(DEFAULT_STATE),
    ...parsed,
    plan: { ...DEFAULT_STATE.plan, ...(parsed.plan || {}) },
    tempObligations: Array.isArray(parsed.tempObligations) ? parsed.tempObligations : [],
    goals: Array.isArray(parsed.goals) ? parsed.goals : structuredClone(DEFAULT_STATE.goals),
    extraIncomes: Array.isArray(parsed.extraIncomes) ? parsed.extraIncomes : [],
    transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
    archives: Array.isArray(parsed.archives) ? parsed.archives : [],
    rolloverDates: Array.isArray(parsed.rolloverDates) ? parsed.rolloverDates : [],
    cards: parsed.cards && parsed.cards.length ? parsed.cards : structuredClone(DEFAULT_STATE.cards),
    accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
    budgets: Array.isArray(parsed.budgets) ? parsed.budgets : [],
    wishlist: Array.isArray(parsed.wishlist) ? parsed.wishlist : [],
    merchantRules: parsed.merchantRules && typeof parsed.merchantRules === 'object' ? parsed.merchantRules : {},
    categoryBudgets: parsed.categoryBudgets && Object.keys(parsed.categoryBudgets).length ? parsed.categoryBudgets : structuredClone(DEFAULT_STATE.categoryBudgets),
    fx: { ...DEFAULT_FX, ...(parsed.fx || {}) }
  };
  if (!s.categoryBudgets.other) s.categoryBudgets.other = { label: 'أخرى', limit: 0 };
  s.transactions.forEach(t => {
    if (!['in', 'transfer', 'claim'].includes(t.kind)) t.kind = 'out';
    delete t.rawSms;
    if (!t.updatedAt) t.updatedAt = t.createdAt || 1;
  });
  delete s.importedKeys;
  return s;
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('my_smart_budget_v3') || localStorage.getItem('my_smart_budget_v2');
    if (!raw) return structuredClone(DEFAULT_STATE);
    return normalizeState(JSON.parse(raw));
  } catch (e) {
    return structuredClone(DEFAULT_STATE);
  }
}

let remoteRef = null, remoteTimer = null;
function setSyncStatus(text) { document.getElementById('sync-status').textContent = text; }
function pushRemote() {
  if (!remoteRef) return;
  clearTimeout(remoteTimer);
  remoteTimer = setTimeout(() => {
    remoteRef.set({ json: JSON.stringify(state), savedAt: state._savedAt || Date.now() })
      .then(() => setSyncStatus('محفوظة في حسابك · لا يراها غيرك'))
      .catch(() => setSyncStatus('تعذر الحفظ في حسابك · محفوظة في هذا المتصفح'));
  }, 700);
}

// Settings = everything except transactions and local bookkeeping.
const LOCAL_ONLY = ['transactions', '_savedAt', '_settingsAt'];
function settingsPayload() {
  const o = {};
  for (const [k, v] of Object.entries(state)) if (!LOCAL_ONLY.includes(k)) o[k] = v;
  return o;
}

/**
 * Persist locally and schedule a sync.
 * saveState()            -> settings changed
 * saveState({tx: [ids]})  -> only these transactions changed
 * saveState({del: [ids]}) -> these transactions were deleted
 */
function saveState(opts = {}) {
  const now = Date.now();
  state._savedAt = now;
  if (opts.tx || opts.del) {
    for (const id of opts.tx || []) { const t = state.transactions.find(x => x.id === id); if (t) { t.updatedAt = now; syncMeta.dirty[id] = 1; delete syncMeta.del[id]; } }
    for (const id of opts.del || []) { syncMeta.del[id] = now; delete syncMeta.dirty[id]; }
  } else {
    state._settingsAt = now;
    syncMeta.settingsDirty = true;
  }
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  persistSyncMeta();
  pushRemote();
  scheduleSync();
}

// ---------- Hosted backend (Netlify functions) ----------
const HOST = { available: false, claimed: false, owner: false, hasInbox: false, key: '' };
const ls = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} }
};
HOST.key = ls.get('budget_owner_key');
// Tap feedback: the pressed button flashes; if it starts a request, it shows a spinner until the
// request settles, then a short green ring so the person knows it went through.
let lastPressed = null, lastPressedAt = 0, inflight = 0;
document.addEventListener('pointerdown', e => {
  const b = e.target.closest('button, label[for], [role="button"]');
  if (!b || b.disabled) return;
  lastPressed = b; lastPressedAt = Date.now();
  b.classList.add('is-pressed'); setTimeout(() => b.classList.remove('is-pressed'), 160);
}, { passive: true });
const realFetch = window.fetch.bind(window);
window.fetch = (...args) => {
  const b = Date.now() - lastPressedAt < 800 && lastPressed && document.contains(lastPressed) ? lastPressed : null;
  if (b) { inflight++; b.classList.add('is-busy'); b.setAttribute('aria-busy', 'true'); lastPressed = null; }
  const done = () => {
    if (!b) return;
    if (--inflight <= 0) inflight = 0;
    b.classList.remove('is-busy'); b.removeAttribute('aria-busy');
    b.classList.add('just-done'); setTimeout(() => b.classList.remove('just-done'), 700);
  };
  return realFetch(...args).then(r => { done(); return r; }, err => { done(); throw err; });
};

async function api(path, opts = {}) {
  const headers = { 'x-budget-key': HOST.key };
  let body = opts.body;
  if (opts.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.json); }
  return fetch(path, { method: opts.method || 'GET', headers, body, cache: 'no-store' });
}
async function refreshHost() {
  try {
    const r = await Promise.race([api('/api/setup'), new Promise((_, rej) => setTimeout(() => rej(new Error('t')), 8000))]);
    if (!r.ok) return;
    const j = await r.json();
    HOST.available = true; HOST.claimed = !!j.claimed; HOST.owner = !!j.owner; HOST.hasInbox = !!j.hasInbox;
  } catch (e) {}
}
const hostReady = (/^https?:$/.test(location.protocol) && !/claude/.test(location.hostname)) ? refreshHost() : Promise.resolve();

// ---------- Sync engine (record-by-record, newest edit wins) ----------
const SYNC_META_KEY = 'budget_sync_meta_v1';
let syncMeta = (() => {
  try { const m = JSON.parse(localStorage.getItem(SYNC_META_KEY) || 'null'); if (m && typeof m === 'object') return { cursor: 0, dirty: {}, del: {}, settingsDirty: false, dropPending: [], ...m }; } catch (e) {}
  return { cursor: 0, dirty: {}, del: {}, settingsDirty: false, dropPending: [] };
})();
function persistSyncMeta() { try { localStorage.setItem(SYNC_META_KEY, JSON.stringify(syncMeta)); } catch (e) {} }
let serverPending = [];
let syncBusy = false, syncAgain = false, syncTimer = null;
function scheduleSync(delay = 1500) {
  if (!HOST.owner) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(), delay);
}
async function syncNow() {
  if (!HOST.owner) return;
  if (syncBusy) { syncAgain = true; return; }
  syncBusy = true;
  let arrived = 0, arrivedClaims = 0;
  try {
    for (let round = 0; round < 20; round++) {
      const dirtyIds = Object.keys(syncMeta.dirty).slice(0, 400);
      const txs = dirtyIds.map(id => state.transactions.find(t => t.id === id)).filter(Boolean)
        .map(t => ({ id: t.id, data: t, updatedAt: t.updatedAt || Date.now() }));
      const dels = Object.entries(syncMeta.del).slice(0, 100).map(([id, u]) => ({ id, data: null, updatedAt: u, deleted: true }));
      const body = { cursor: syncMeta.cursor, txs: [...txs, ...dels], dropPending: syncMeta.dropPending.slice(0, 200) };
      if (syncMeta.settingsDirty) {
        if (!state._settingsAt) state._settingsAt = Date.now();
        body.settings = { data: settingsPayload(), updatedAt: state._settingsAt };
      }
      const r = await api('/api/sync', { method: 'POST', json: body });
      if (r.status === 401) { HOST.owner = false; renderHostPanel(); setSyncStatus('انتهى ربط هذا الجهاز · افتح ربط البنك'); return; }
      if (!r.ok) throw new Error('sync ' + r.status);
      const j = await r.json();
      dirtyIds.forEach(id => { const t = state.transactions.find(x => x.id === id); if (!t || (t.updatedAt || 0) <= (txs.find(x => x.id === id)?.updatedAt || 0)) delete syncMeta.dirty[id]; });
      dels.forEach(d => { if (syncMeta.del[d.id] === d.updatedAt) delete syncMeta.del[d.id]; });
      syncMeta.dropPending = syncMeta.dropPending.slice(body.dropPending.length);
      if (body.settings && state._settingsAt === body.settings.updatedAt) syncMeta.settingsDirty = false;

      for (const id of j.dropped || []) { state.transactions = state.transactions.filter(t => t.id !== id); delete syncMeta.dirty[id]; }
      for (const row of j.txs || []) {
        const i = state.transactions.findIndex(t => t.id === row.id);
        const local = i >= 0 ? state.transactions[i] : null;
        if (local && syncMeta.dirty[row.id] && (local.updatedAt || 0) > row.updatedAt) continue;
        if (syncMeta.del[row.id] && syncMeta.del[row.id] > row.updatedAt) continue;
        if (row.deleted) { if (i >= 0) state.transactions.splice(i, 1); continue; }
        const t = { ...row.data, id: row.id, updatedAt: row.updatedAt };
        if (t.hour != null && !t.period) t.period = currentTimePeriod(t.hour);
        delete t.rawSms;
        if (i >= 0) state.transactions[i] = t;
        else {
          // a bill that reached the server before the obligation did: link it here
          if (t.kind === 'out' && !t.obligationId) {
            const r = applyRules(t, { obligations: state.obligations, merchantRules: {}, cards: state.cards }, '');
            if (r.obligationId) { Object.assign(t, { obligationId: r.obligationId, bucket: 'fixed', category: 'bills' }); t.updatedAt = Date.now(); syncMeta.dirty[t.id] = 1; }
          }
          state.transactions.unshift(t);
          if (t.source === 'shortcut' || t.source === 'ai_device') { if (t.kind === 'claim') arrivedClaims++; else arrived++; }
        }
      }
      if (j.settings && !syncMeta.settingsDirty && j.settings.updatedAt > (state._settingsAt || 0)) {
        const txsKeep = state.transactions;
        state = normalizeState({ ...j.settings.data, transactions: txsKeep });
        state._settingsAt = j.settings.updatedAt;
      }
      serverPending = (j.pending || []).filter(p => !syncMeta.dropPending.includes(p.id));
      syncMeta.cursor = j.cursor;
      persistSyncMeta();
      const moreLocal = Object.keys(syncMeta.dirty).length || Object.keys(syncMeta.del).length || syncMeta.settingsDirty;
      if (!j.more && !moreLocal) break;
    }
    state.transactions.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
    const cycle = computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date());
    let obPaid = false;
    for (const t of state.transactions) {
      if (!t.obligationId || !inWindow(t.date, cycle)) continue;
      const ob = state.obligations.find(o => o.id === t.obligationId);
      if (ob && !ob.paid && obligationCovered(ob, cycle)) { ob.paid = true; ob.paidAt = Date.now(); obPaid = true; }
    }
    if (obPaid) saveState();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    renderAll();
    if (arrived || arrivedClaims) showToast([arrived ? `وصلت ${arrived} عملية من البنك` : '', arrivedClaims ? `${arrivedClaims} مطالبة مستحقة جديدة` : ''].filter(Boolean).join(' · '));
    setSyncStatus('متزامن · ' + new Date().toLocaleTimeString('ar-SA-u-nu-latn', { hour: '2-digit', minute: '2-digit' }));
  } catch (e) {
    setSyncStatus('تعذر الاتصال بالخادم · التعديلات محفوظة على الجهاز وتُرسل لاحقاً');
  } finally {
    syncBusy = false;
    if (syncAgain) { syncAgain = false; scheduleSync(300); }
  }
}

// claude.ai copy: one private document per person (single device class, whole state).
async function connectCloud() {
  try {
    const use = window.claude && window.claude.use;
    let ref = null;
    if (use) {
      const [db, user] = await Promise.all([use('db'), use('user')]);
      const id = db && user ? await user.id() : null;
      if (id) ref = db.doc('data/users/' + id + '/state');
    }
    if (!ref) { if (!HOST.owner) { await hostReady; setSyncStatus(HOST.claimed ? 'هذا المتصفح غير مربوط ببياناتك' : HOST.available ? 'محفوظة على هذا الجهاز · جهّز الربط لتزامن أجهزتك' : 'محفوظة في هذا المتصفح فقط'); } return; }
    const snap = await Promise.race([ref.get(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]);
    remoteRef = ref;
    const d = snap.exists ? snap.data() : null;
    if (d && typeof d.json === 'string' && Number(d.savedAt || 0) > Number(state._savedAt || 0)) {
      state = normalizeState(JSON.parse(d.json));
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
      renderAll();
    } else if (state._savedAt) pushRemote();
    setSyncStatus('محفوظة في حسابك · لا يراها غيرك');
  } catch (e) {
    setSyncStatus('تعذر الاتصال بالحفظ السحابي · محفوظة في هذا المتصفح');
  }
}

let state = loadState();
let budgetChart = null;
const chartGap = () => (window.budgetTheme && budgetTheme.isLight() ? '#ffffff' : '#131917');
// light, dark, or following the device: the header button cycles through them
const THEME_NAMES = { auto: 'حسب الجهاز', light: 'نهاري', dark: 'ليلي' };
const THEME_ICONS = { auto: 'sun-moon', light: 'sun', dark: 'moon' };
function paintThemeButton() {
  const t = window.budgetTheme ? budgetTheme.get() : 'auto', btn = document.getElementById('btn-theme');
  btn.setAttribute('aria-label', `المظهر: ${THEME_NAMES[t]}`); btn.title = `المظهر: ${THEME_NAMES[t]}`;
  btn.innerHTML = `<i data-lucide="${THEME_ICONS[t]}" class="w-5 h-5"></i>`;
  if (window.lucide) lucide.createIcons();
}
document.getElementById('btn-theme').addEventListener('click', () => {
  if (!window.budgetTheme) return;
  const next = { auto: 'light', light: 'dark', dark: 'auto' }[budgetTheme.get()] || 'auto';
  budgetTheme.set(next); paintThemeButton();
  showToast(`المظهر: ${THEME_NAMES[next]}${next === 'auto' ? ' (يتغيّر مع نهاري وليلي الجوال)' : ''}`);
});
window.addEventListener('themechange', () => {
  if (budgetChart) { budgetChart.data.datasets[0].borderColor = chartGap(); budgetChart.update('none'); }
});
paintThemeButton();
// the chart sits folded on the home page; draw it at its real size when opened
document.getElementById('chart-card').addEventListener('toggle', e => { if (e.target.open && budgetChart) budgetChart.resize(); });
let periodOffset = 0;
let pendingImports = [];

const fmt2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

// ---------- Dates & periods ----------
function todayKey() { return keyOf(new Date()); }
function getWindow(offset = periodOffset) { return computeWindow(state.plan, offset, new Date()); }

function currentTimePeriod(hh) {
  const h = hh ?? new Date().getHours();
  if (h >= 5 && h < 12) return 'صباحاً';
  if (h >= 12 && h < 17) return 'ظهراً';
  if (h >= 17 && h < 22) return 'مساءً';
  return 'ليلاً';
}

// ---------- UI helpers ----------
let undoFn = null;
function showToast(msg, undo) {
  const el = document.getElementById('toast');
  document.getElementById('toast-msg').textContent = msg;
  const ub = document.getElementById('toast-undo');
  undoFn = undo || null;
  ub.classList.toggle('hidden', !undo);
  el.classList.remove('hidden'); el.classList.add('flex');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => { el.classList.add('hidden'); el.classList.remove('flex'); undoFn = null; }, undo ? 7000 : 3200);
}
document.getElementById('toast-undo').addEventListener('click', () => {
  if (undoFn) { const f = undoFn; undoFn = null; f(); }
  document.getElementById('toast').classList.add('hidden');
});

function askConfirm(title, desc, onConfirm) {
  const modal = document.getElementById('confirm-modal');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-desc').textContent = desc;
  modal.classList.remove('hidden'); modal.classList.add('flex');
  const okBtn = document.getElementById('confirm-ok'), cancelBtn = document.getElementById('confirm-cancel');
  const cleanup = () => { modal.classList.add('hidden'); modal.classList.remove('flex'); okBtn.removeEventListener('click', okH); cancelBtn.removeEventListener('click', cH); };
  const okH = () => { cleanup(); onConfirm(); };
  const cH = () => cleanup();
  okBtn.addEventListener('click', okH); cancelBtn.addEventListener('click', cH);
}

// ---------- SMS parsing (shared with the server: parser.mjs) ----------
function parseSms(rawText) {
  const p = parseBankSms(rawText, { cards: state.cards, today: todayKey(), fx: { ...DEFAULT_FX, ...(state.fx || {}) } });
  if (!p) return null;
  const ruled = p.kind === 'out' || p.ewallet ? applyRules(p, { obligations: state.obligations, merchantRules: state.merchantRules, cards: state.cards }, rawText) : p;
  return { ...ruled, fp: p.kind === 'claim' ? claimKey(p) : smsFingerprint(rawText), raw: rawText };
}
const splitMessages = splitSms;

// ---------- Metrics (period aware) ----------
// a pocket with "no limit" is only tracked: it takes nothing from the plan and has no "remaining"
const POCKET_KEYS = { daily: 'dailyLimit', weekly: 'weeklyLimit', shopping: 'shoppingMonthly', car: 'carMonthly', occasions: 'occasionsMonthly', emergency: 'emergencyMonthly' };
function noLimit(k) { return (state.plan.trackOnly && (k === 'daily' || k === 'weekly')) || !!(state.plan.noLimit || {})[k]; }
function planVal(k) { return noLimit(k) ? 0 : Number(state.plan[POCKET_KEYS[k]] ?? 0); }
function computeMetrics(w) {
  const M = w.months, D = w.days;
  const fixedMonthly = state.obligations.reduce((s, o) => s + Number(o.amount || 0), 0);
  const fixedTotal = fixedMonthly * M;
  const tempScale = t => Math.min(M, Math.max(1, Number(t.monthsLeft || 1)));
  const occasionsMonthly = noLimit('occasions') ? 0 : Number(state.plan.occasionsMonthly ?? 200);
  const occasionsBudget = occasionsMonthly * M;
  const socialTempTotal = state.tempObligations.filter(o => TEMP_TYPE_META[o.type]?.usesReserve).reduce((s, o) => s + Number(o.amount || 0) * tempScale(o), 0);
  const otherTempTotal = state.tempObligations.filter(o => !TEMP_TYPE_META[o.type]?.usesReserve).reduce((s, o) => s + Number(o.amount || 0) * tempScale(o), 0);
  const tempTotal = socialTempTotal + otherTempTotal;
  const socialCoveredByReserve = Math.min(occasionsBudget, socialTempTotal);
  const socialOverflow = Math.max(0, socialTempTotal - occasionsBudget);
  const extraTempDeduction = otherTempTotal + socialOverflow;

  const extras = state.extraIncomes.filter(ex => inWindow(ex.date, w));
  const extraByTarget = { debts: 0, emergency: 0, savings: 0, occasions: 0, shopping: 0, cycle: 0 };
  let extraIncomeTotal = 0;
  extras.forEach(ex => { const a = Number(ex.amount || 0); extraIncomeTotal += a; if (extraByTarget[ex.target] !== undefined) extraByTarget[ex.target] += a; });

  const txs = generalTransactions(state).filter(t => inWindow(t.date, w));
  const outs = txs.filter(t => t.kind === 'out');
  // money landing straight in a savings account (profit, gifts saved) is wealth, not this period's income
  const ins = txs.filter(t => t.kind === 'in' && accountTypeOf(t) !== 'savings');
  // a deposit close to the monthly salary is the salary, even when the bank message doesn't say "راتب"
  // (an incoming transfer from the employer); otherwise it would be counted on top of the salary
  const NOT_INCOME = ['in_dividend', 'in_loan', 'in_loan_back'];
  const isSalary = t => t.category === 'in_salary' || (state.plan.incomeMode !== 'flex' && !NOT_INCOME.includes(t.category) && state.salary > 0 && Math.abs(Number(t.amount || 0) - state.salary) <= state.salary * 0.15);
  const salaryDeposits = ins.filter(isSalary).reduce((s, t) => s + Number(t.amount || 0), 0);
  // dividends belong to the investments side, not the spending budget
  const otherDeposits = ins.filter(t => !isSalary(t) && !NOT_INCOME.includes(t.category)).reduce((s, t) => s + Number(t.amount || 0), 0);
  const dividends = ins.filter(t => t.category === 'in_dividend').reduce((s, t) => s + Number(t.amount || 0), 0);
  const flex = state.plan.incomeMode === 'flex';
  const plannedSalary = flex ? 0 : state.salary * M;
  // variable income: the amount the user had when they started counts once, in the period it was set
  const flexStart = flex && state.plan.flexStartDate && inWindow(state.plan.flexStartDate, w) ? Number(state.plan.flexStart) || 0 : 0;
  // the salary pays for the whole month: a day or a week gets its share, not the full deposit that landed in it
  // no salary entered: whatever salary deposits arrived are the income, like variable income
  const incomeBase = flex ? flexStart + salaryDeposits : !(state.salary > 0) ? salaryDeposits : M < 0.95 ? plannedSalary : Math.max(plannedSalary, salaryDeposits);
  // money left from the previous salary period, entered by the owner for the period it carries into
  const carry = Object.entries(state.carryovers || {}).reduce((sum, [startKey, amount]) => {
    const cyc = computeWindow({ ...state.plan, periodType: 'monthly' }, 0, parseKey(startKey));
    if (cyc.startKey !== startKey) return sum;
    if (M >= 0.95) return sum + (inWindow(startKey, w) ? Number(amount) || 0 : 0);
    // a day or a week inside that period gets its share, like the salary
    return sum + (w.startKey >= cyc.startKey && w.startKey <= cyc.endKey ? (Number(amount) || 0) * (w.days / cyc.days) : 0);
  }, 0);
  // the period's income is what came in during it; what was left from before is shown in the total, not as income
  const effectiveIncome = incomeBase + otherDeposits + extraByTarget.cycle;
  const totalAvailable = effectiveIncome + carry;

  const remainingAfterFixed = effectiveIncome - fixedTotal - extraTempDeduction;
  const dailyBudget = planVal('daily') * D;
  const weeklyBudget = planVal('weekly') * D / 7;
  const shoppingBase = planVal('shopping') * M;
  const includesToday = w.status === 'current';
  const shoppingTotal = shoppingBase + (includesToday ? state.shoppingBonusFromDaily : 0) + extraByTarget.shopping;
  const carBudget = planVal('car') * M;
  const occasionsTotal = occasionsBudget + extraByTarget.occasions;
  const emergencyPlanned = planVal('emergency') * M;
  const emergencyBase = emergencyPlanned + extraByTarget.emergency;
  // what the people holding your cards may spend this period
  const delegatedBudget = state.cards.filter(c => c.holder).reduce((s, c) => s + Number(c.limit || 0) * M, 0);
  const rawSavings = remainingAfterFixed - dailyBudget - weeklyBudget - shoppingBase - carBudget - occasionsBudget - emergencyPlanned - delegatedBudget + extraByTarget.savings;

  let emergencyEffective = emergencyBase, netSavings = rawSavings;
  if (rawSavings > 0) {
    if (state.plan.emergencyBoost === 'half') { const shift = Math.round(rawSavings / 2); emergencyEffective += shift; netSavings -= shift; }
    else if (state.plan.emergencyBoost === 'full') { emergencyEffective += rawSavings; netSavings = 0; }
  }

  const spentByBucket = { daily: 0, weekly: 0, shopping: 0, car: 0, occasions: 0, emergency: 0, fixed: 0 };
  const spentByCard = {}; state.cards.forEach(c => spentByCard[c.id] = 0);
  const spentByCategory = {}; Object.keys(state.categoryBudgets).forEach(k => spentByCategory[k] = 0);
  let totalSpent = 0, deliveryTotal = 0, deliveryCount = 0, bnplTotal = 0, bnplCount = 0;
  const periodTotals = { 'صباحاً': 0, 'ظهراً': 0, 'مساءً': 0, 'ليلاً': 0 };
  const smallMerchantMap = {};
  // cards handed to other people: tracked per person, kept out of the owner's own spending
  const holderOfCard = Object.fromEntries(state.cards.filter(c => c.holder).map(c => [c.id, c.holder]));
  const byHolder = {};
  outs.forEach(tx => {
    const amt = Number(tx.amount || 0);
    const holder = holderOfCard[tx.cardId];
    if (holder) {
      if (spentByCard[tx.cardId] !== undefined) spentByCard[tx.cardId] += amt;
      byHolder[holder] = (byHolder[holder] || 0) + amt;
      return;
    }
    totalSpent += amt;
    if (spentByBucket[tx.bucket] !== undefined) spentByBucket[tx.bucket] += amt;
    if (tx.cardId && spentByCard[tx.cardId] !== undefined) spentByCard[tx.cardId] += amt;
    const cat = tx.category || detectCategory(tx.merchant);
    if (spentByCategory[cat] !== undefined) spentByCategory[cat] += amt; else spentByCategory.other += amt;
    if (cat === 'delivery') { deliveryTotal += amt; deliveryCount++; }
    if (cat === 'bnpl') { bnplTotal += amt; bnplCount++; }
    if (tx.period && periodTotals[tx.period] !== undefined) periodTotals[tx.period] += amt;
    if (amt <= 45) {
      const key = (tx.merchant || 'غير محدد').trim();
      if (!smallMerchantMap[key]) smallMerchantMap[key] = { count: 0, total: 0 };
      smallMerchantMap[key].count++; smallMerchantMap[key].total += amt;
    }
  });
  const totalDeposits = salaryDeposits + otherDeposits;

  const today = todayKey();
  const todayDailySpent = generalTransactions(state).filter(t => t.kind === 'out' && t.bucket === 'daily' && t.date === today && !holderOfCard[t.cardId]).reduce((s, t) => s + Number(t.amount || 0), 0);

  const spendable = dailyBudget + weeklyBudget + shoppingTotal;
  const spentOperational = spentByBucket.daily + spentByBucket.weekly + spentByBucket.shopping;
  const elapsed = Math.max(1, w.elapsed);
  const avgDailyActual = outs.length ? spentOperational / elapsed : 0;
  const remOperational = spendable - spentOperational;
  const projectedDays = avgDailyActual > 0 ? remOperational / avgDailyActual : w.daysLeft;
  const reaches = avgDailyActual === 0 || projectedDays >= w.daysLeft;
  const monthsToEmergency = emergencyEffective > 0 ? state.plan.emergencyGoal / (emergencyEffective / M) : 0;

  return {
    w, M, D, txs, outs, ins, fixedMonthly, fixedTotal, tempTotal, socialTempTotal, otherTempTotal, socialCoveredByReserve, socialOverflow, extraTempDeduction,
    occasionsBudget, occasionsTotal, extras, extraIncomeTotal, extraByTarget, plannedSalary, salaryDeposits, otherDeposits, totalDeposits, effectiveIncome,
    dividends, remainingAfterFixed, dailyBudget, weeklyBudget, shoppingBase, shoppingTotal, carBudget, emergencyBase, emergencyEffective,
    rawSavings, netSavings, spentByBucket, spentByCard, byHolder, delegatedBudget, flex, flexStart, carry, totalAvailable, spentByCategory, todayDailySpent, totalSpent, monthsToEmergency,
    deliveryTotal, deliveryCount, bnplTotal, bnplCount, periodTotals, smallMerchantMap,
    spendable, spentOperational, remOperational, avgDailyActual, reaches, projectedDays
  };
}

// ---------- Rendering ----------
function money(v) { return `${fmt2.format(v)} <span class="text-xs font-medium text-slate-400">ر.س</span>`; }

function populateSelects() {
  const cardOpts = state.cards.map(c => `<option value="${esc(c.id)}">${esc(c.name)} (*${esc(c.digits)})</option>`).join('');
  const txCard = document.getElementById('tx-card'); const prevCard = txCard.value;
  txCard.innerHTML = cardOpts; if (prevCard) txCard.value = prevCard;
  const bucketSel = document.getElementById('tx-bucket'); const prevB = bucketSel.value;
  bucketSel.innerHTML = Object.entries(BUCKET_META).map(([k, b]) => `<option value="${k}">${b.label}</option>`).join('');
  if (prevB) bucketSel.value = prevB;
  fillCategorySelect();
}
function fillCategorySelect() {
  const isIn = document.getElementById('tx-kind-in').checked, isTr = document.getElementById('tx-kind-transfer').checked;
  const sel = document.getElementById('tx-category'); const prev = sel.value;
  sel.closest('div').classList.toggle('hidden', isTr);
  const entries = isIn ? Object.entries(INCOME_CATS) : Object.entries(state.categoryBudgets).map(([k, c]) => [k, c.label]);
  sel.innerHTML = entries.map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join('');
  if (entries.some(([k]) => k === prev)) sel.value = prev;
  document.getElementById('tx-bucket-wrap').classList.toggle('hidden', isIn || isTr);
}

function renderPeriodBar(w) {
  document.querySelectorAll('.period-btn').forEach(b => {
    const a = b.dataset.period === w.type;
    b.classList.toggle('active', a); b.classList.toggle('text-slate-300', !a);
    b.setAttribute('aria-checked', a ? 'true' : 'false'); b.setAttribute('role', 'radio');
  });
  document.getElementById('period-label').textContent = w.label;
  const statusTxt = w.status === 'current' ? `باقي ${w.daysLeft} يوم` : (w.status === 'past' ? 'فترة منتهية' : 'فترة قادمة');
  document.getElementById('period-sub').textContent = `${PERIOD_LABELS[w.type]} · ${w.days} يوم · ${statusTxt}`;
  const isCustom = w.type === 'custom';
  document.getElementById('custom-range').classList.toggle('hidden', !isCustom);
  document.getElementById('period-prev').classList.toggle('invisible', isCustom);
  document.getElementById('period-next').classList.toggle('invisible', isCustom);
  document.getElementById('period-today').classList.toggle('hidden', isCustom || periodOffset === 0);
  document.getElementById('custom-start').value = w.startKey;
  document.getElementById('custom-end').value = w.endKey;
}

function renderDashboard(m) {
  const w = m.w;
  document.getElementById('kpi-salary').innerHTML = money(m.effectiveIncome);
  document.getElementById('kpi-total').innerHTML = money(m.totalAvailable);
  {
    const hc = new Set(state.cards.filter(c => c.holder).map(c => c.id));
    const spentOwn = m.outs.filter(t => t.bucket !== 'fixed' && !hc.has(t.cardId)).reduce((s, t) => s + Number(t.amount || 0), 0);
    const left = m.totalAvailable - m.fixedTotal - m.tempTotal - spentOwn;
    luxLeft = m.totalAvailable > 0 ? left : null;
    const bal = computeBalances(state);
    const accs = (state.accounts || []).filter(a => !a.archived && (a.type === 'bank' || a.type === 'ewallet'));
    const known = accs.some(a => bal[a.id] && (bal[a.id].source === 'bank' || Number(a.opening) || bal[a.id].count));
    const bank = accs.reduce((s, a) => s + (bal[a.id]?.balance || 0), 0);
    const el = document.getElementById('kpi-left');
    el.classList.toggle('hidden', !(m.totalAvailable > 0) && !known);
    el.innerHTML = (m.totalAvailable > 0 ? `<div class="flex justify-between gap-2"><span>المتبقي بعد الالتزامات والصرف</span><span class="font-bold num ${left < 0 ? 'text-rose-300' : 'text-emerald-300'}">${money2(left)}</span></div>` : '')
      + (known ? `<div class="flex justify-between gap-2"><span>رصيدك الفعلي بالبنك</span><span class="font-bold num text-white">${money2(bank)}</span></div>` : '')
      + (m.totalAvailable > 0 && known && m.w.status === 'current' ? `<div class="flex justify-between gap-2 text-slate-400"><span>الفرق بينهم</span><span class="num">${money2(bank - left)}</span></div><p class="text-[10px] text-slate-500">الفرق يجي من راتب ما نزل بعد، أو التزام انسدد، أو عملية ما انسجلت.</p>` : '');
  }
  document.getElementById('kpi-total-sub').textContent = m.carry > 0 ? `الدخل ${fmt0.format(m.effectiveIncome)} + المتبقي من قبل ${fmt0.format(m.carry)}` : 'الدخل بس. لو معك مبلغ من الفترة اللي فاتت اضغط «المتبقي من قبل»';
  const incParts = m.flex ? [m.flexStart ? `البداية ${fmt0.format(m.flexStart)}` : '', m.salaryDeposits ? `رواتب ${fmt0.format(m.salaryDeposits)}` : ''].filter(Boolean)
    : !(state.salary > 0) ? [m.salaryDeposits ? `من الإيداعات ${fmt0.format(m.salaryDeposits)}` : 'بدون راتب محدد · من الإيداعات']
    : [m.M < 0.95 ? `نصيب الفترة من الراتب ${fmt0.format(m.plannedSalary)}` : `راتب ${fmt0.format(Math.max(m.plannedSalary, m.salaryDeposits))}`];
  if (m.otherDeposits > 0) incParts.push(`إيداعات ${fmt0.format(m.otherDeposits)}`);
  if (m.extraByTarget.cycle > 0) incParts.push(`إضافي ${fmt0.format(m.extraByTarget.cycle)}`);
  document.getElementById('kpi-income-sub').textContent = incParts.join(' + ');
  document.getElementById('kpi-fixed').innerHTML = money(m.fixedTotal + m.tempTotal);
  document.getElementById('kpi-fixed-pct').textContent = m.tempTotal > 0
    ? `${fmt0.format(m.fixedTotal)} ثابتة + ${fmt0.format(m.tempTotal)} مؤقتة`
    : `${((m.fixedTotal / Math.max(1, m.effectiveIncome)) * 100).toFixed(1)}% من الدخل (${state.obligations.length} بنود)`;
  document.getElementById('chart-salary-lbl').textContent = `${fmt2.format(m.effectiveIncome)} ر.س`;

  const savEl = document.getElementById('kpi-savings');
  if (m.rawSavings < 0) {
    savEl.className = 'text-xl sm:text-2xl font-bold text-rose-400 num';
    savEl.innerHTML = `-${fmt2.format(Math.abs(m.rawSavings))} <span class="text-xs font-medium">عجز</span>`;
    document.getElementById('kpi-savings-sub').textContent = 'عدّل البنود في تبويب الخطة';
  } else {
    savEl.className = 'text-xl sm:text-2xl font-bold text-emerald-400 num';
    savEl.innerHTML = money(m.netSavings);
    document.getElementById('kpi-savings-sub').textContent = state.plan.emergencyBoost === 'none'
      ? `${((m.netSavings / Math.max(1, m.effectiveIncome)) * 100).toFixed(1)}% من دخل الفترة`
      : `تسريع الطوارئ مفعل (+${fmt0.format(m.emergencyEffective - m.emergencyBase)} ر.س)`;
  }

  const runwayEl = document.getElementById('kpi-runway-status');
  if (w.status === 'future') {
    runwayEl.className = 'text-lg sm:text-xl font-bold text-slate-300'; runwayEl.textContent = 'فترة لم تبدأ';
  } else if (w.status === 'past') {
    const ok = m.remOperational >= 0;
    runwayEl.className = `text-lg sm:text-xl font-bold ${ok ? 'text-emerald-400' : 'text-rose-400'}`;
    runwayEl.textContent = ok ? `انتهت بفائض ${fmt0.format(m.remOperational)}` : `انتهت بتجاوز ${fmt0.format(-m.remOperational)}`;
  } else if (m.reaches) {
    runwayEl.className = 'text-lg sm:text-xl font-bold text-emerald-400'; runwayEl.textContent = 'بتوصل بأمان';
  } else {
    runwayEl.className = 'text-lg sm:text-xl font-bold text-rose-400';
    runwayEl.textContent = `ينفد قبل النهاية بـ ${Math.max(1, Math.round(w.daysLeft - m.projectedDays))} يوم`;
  }
  // paying a fixed bill is the obligation itself (already counted in the obligations card), not extra spending
  const billsPaid = m.spentByBucket.fixed || 0;
  const othersSpent = Object.values(m.byHolder).reduce((s, v) => s + v, 0);
  document.getElementById('kpi-spent').textContent = `مصروفك: ${fmt2.format(m.totalSpent - billsPaid)} ر.س${billsPaid ? ` · سداد التزامات ${fmt2.format(billsPaid)}` : ''}${othersSpent ? ` · المسؤولين ${fmt2.format(othersSpent)}` : ''}`;
  document.getElementById('kpi-tx-count').textContent = `${m.outs.length} سحب · ${m.ins.length} إيداع`;

  // Daily card (always about today) + automatic daily surplus pot
  const sp = computeDailySurplus({ ...state, transactions: generalTransactions(state) }, new Date());
  luxSp = sp;
  const lim = sp.today.limit;
  const pct = Math.min(100, (sp.today.spent / Math.max(1, lim)) * 100);
  document.getElementById('daily-rem-today').textContent = fmt2.format(Math.max(0, sp.today.left));
  document.getElementById('daily-meta-today').textContent = `الحد اليومي: ${fmt2.format(lim)} ر.س · مصروف اليوم: ${fmt2.format(sp.today.spent)} ر.س`;
  const bar = document.getElementById('daily-bar-today');
  bar.style.width = `${pct}%`;
  bar.className = sp.today.left < 0 ? (sp.today.overBeyondPot > 0 ? 'bg-rose-500' : 'bg-amber-400') + ' h-full rounded-full transition-all duration-300' : 'bg-emerald-400 h-full rounded-full transition-all duration-300';

  const potEl = document.getElementById('surplus-balance');
  potEl.textContent = `${sp.balance < 0 ? '-' : ''}${fmt2.format(Math.abs(sp.balance))} ر.س`;
  potEl.className = `text-xl font-bold num ${sp.balance < 0 ? 'text-rose-300' : 'text-emerald-300'}`;
  const y = sp.yesterday;
  const yTxt = !y ? 'أول يوم في الدورة، يبدأ الترحيل من بكرة.'
    : y.surplus > 0 ? `+${fmt2.format(y.surplus)} ر.س من أمس`
    : y.surplus < 0 ? `أمس تجاوزت الحد بـ ${fmt2.format(-y.surplus)} ر.س، وغطاها الفائض`
    : 'أمس صرفت الحد بالضبط';
  document.getElementById('surplus-yesterday').textContent = yTxt;
  const parts = [`تجمّع ${fmt2.format(sp.earned)}`];
  if (sp.coveredDaily) parts.push(`غطّى أيام تجاوز بـ ${fmt2.format(sp.coveredDaily)}`);
  document.getElementById('surplus-detail').textContent = parts.join(' · ') + ` · منذ ${(sp.fromKey || sp.cycle.startKey).slice(5).replace('-', '/')}`;
  document.getElementById('surplus-today').textContent =
    sp.today.overBeyondPot > 0 ? `تجاوزت حد اليوم بـ ${fmt2.format(-sp.today.left)} ر.س: الفائض غطّى ${fmt2.format(sp.available)} والباقي ${fmt2.format(sp.today.overBeyondPot)} في خطة التعافي تحت.`
    : sp.today.left < 0 ? `تجاوزت حد اليوم بـ ${fmt2.format(-sp.today.left)} ر.س، والفائض يغطيها.`
    : sp.available > 0 ? `تقدر تصرف اليوم لين ${fmt2.format(sp.today.leftWithPot)} ر.س بدون ما تتجاوز.` : '';

  // this week's own pot
  const wk = sp.week;
  if (wk) {
    const d = k => `${Number(k.slice(8))}/${Number(k.slice(5, 7))}`;
    document.getElementById('week-title').textContent = `الأسبوعي حتى ${d(wk.to)}`;
    const wl = document.getElementById('week-left');
    wl.textContent = wk.left < 0 ? `عجز ${fmt2.format(-wk.left)} ر.س` : `${fmt2.format(wk.left)} ر.س`;
    wl.className = `text-lg font-bold num whitespace-nowrap ${wk.left < 0 ? 'text-rose-300' : 'text-amber-200'}`;
    document.getElementById('week-meta').textContent = `صرفت ${fmt2.format(wk.spent)} من ${fmt2.format(wk.allowance)} ر.س`
      + (wk.days < 7 ? ` (حد ${wk.days} أيام بس، لأن الشهر بدأ وسط الأسبوع)` : '');
    const earlier = Math.max(0, sp.weeklyDeficit - Math.max(0, -wk.left));
    document.getElementById('week-hint').textContent = [
      wk.left < 0 && sp.available > 0 ? `فائضك اليومي (${fmt2.format(sp.available)}) يقدر يغطي ${fmt2.format(Math.min(sp.available, -wk.left))} منه` : '',
      earlier > 0 ? `وعجز أسابيع سابقة في هذا الشهر: ${fmt2.format(earlier)}` : '',
      'يتجدد كل أسبوع.',
    ].filter(Boolean).join(' · ');
  }

  const recStrip = document.getElementById('recovery-strip');
  if (sp.today.overBeyondPot > 0) {
    const over = sp.today.overBeyondPot, perDay = over / state.plan.recoveryDays, tempLimit = Math.max(10, state.plan.dailyLimit - perDay);
    document.getElementById('recovery-text').textContent = `تجاوزت حدّ اليوم والفائض بـ ${fmt2.format(over)} ر.س. لتغطيته خلال ${state.plan.recoveryDays} أيام يصير حدّك ${fmt2.format(tempLimit)} ر.س/يوم.`;
    recStrip.classList.remove('hidden');
    document.querySelectorAll('.rec-btn').forEach(b => {
      const act = Number(b.dataset.recoveryDays) === state.plan.recoveryDays;
      b.className = act ? 'rec-btn px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-500 text-white' : 'rec-btn px-2.5 py-1 rounded-lg text-[11px] font-medium bg-rose-500/20 text-rose-200';
    });
  } else recStrip.classList.add('hidden');

  const pockets = [
    { key: 'daily', title: 'المصروف اليومي', budget: m.dailyBudget, spent: m.spentByBucket.daily, note: `${fmt0.format(state.plan.dailyLimit)} ر.س × ${w.days} يوم`, accent: '#3b82f6' },
    { key: 'weekly', title: 'الأسبوعي الداعم', budget: m.weeklyBudget, spent: m.spentByBucket.weekly, note: `${fmt0.format(state.plan.weeklyLimit)} ر.س أسبوعياً × ${(w.days / 7).toFixed(1)} أسبوع${sp.coveredWeekly ? ` · الفائض اليومي غطّى ${fmt0.format(sp.coveredWeekly)}` : ' · يدعمه الفائض اليومي'}`, accent: '#f59e0b' },
    { key: 'shopping', title: 'صندوق المشتريات', budget: m.shoppingTotal, spent: m.spentByBucket.shopping, note: m.shoppingTotal > m.shoppingBase ? `أساسي ${fmt0.format(m.shoppingBase)} + دعم ${fmt0.format(m.shoppingTotal - m.shoppingBase)} ر.س` : `${fmt0.format(m.shoppingBase)} ر.س شهرياً`, accent: '#a855f7' },
    { key: 'emergency', title: 'كاش الطوارئ', budget: m.emergencyEffective, spent: m.spentByBucket.emergency, note: `الهدف ${fmt0.format(state.plan.emergencyGoal)} ر.س ← خلال ${m.monthsToEmergency.toFixed(1)} شهر`, accent: '#14b8a6' },
    { key: 'car', title: 'السيارة والتأمين', budget: m.carBudget, spent: m.spentByBucket.car, note: `${fmt0.format(state.plan.carMonthly)} ر.س شهرياً`, accent: '#0ea5e9' },
    { key: 'occasions', title: 'المناسبات والعزائم', budget: m.occasionsTotal, spent: m.spentByBucket.occasions + m.socialCoveredByReserve, note: m.socialTempTotal > 0 ? `يغطي ${fmt0.format(m.socialCoveredByReserve)} ر.س من العانيات والعزائم` : 'احتياطي للعانيات والعزائم', accent: '#ec4899' }
  ];
  luxPockets = Object.fromEntries(pockets.map(p => [p.key, noLimit(p.key) ? 0 : p.budget]));
  document.getElementById('pockets-grid').innerHTML = pockets.map(p => {
    if (noLimit(p.key)) return `<div class="surface-card rounded-2xl p-3 sm:p-4 flex flex-col justify-between gap-2">
      <div>
        <div class="flex items-center justify-between gap-2"><span class="text-xs sm:text-sm font-bold text-white">${p.title}</span><span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${p.accent}"></span></div>
        <div class="mt-2 flex items-baseline justify-between gap-2 flex-wrap">
          <span class="text-base sm:text-xl font-bold num text-white">${fmt0.format(p.spent)} <span class="text-[10px] sm:text-xs font-normal text-slate-400">صرفتها</span></span>
          <span class="text-[10px] sm:text-xs text-slate-400">بدون حد</span>
        </div>
      </div>
      <div class="hidden sm:block text-xs text-slate-500">تتبّع بس. تقدر تحط له حد من تبويب الخطة.</div>
    </div>`;
    const rem = p.budget - p.spent, pc = Math.min(100, (p.spent / Math.max(1, p.budget)) * 100), over = rem < 0;
    return `<div class="surface-card rounded-2xl p-3 sm:p-4 flex flex-col justify-between gap-2">
      <div>
        <div class="flex items-center justify-between gap-2"><span class="text-xs sm:text-sm font-bold text-white">${p.title}</span><span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${p.accent}"></span></div>
        <div class="mt-2 flex items-baseline justify-between gap-2 flex-wrap">
          <span class="text-base sm:text-xl font-bold num ${over ? 'text-rose-400' : 'text-white'}">${fmt0.format(rem)} <span class="text-[10px] sm:text-xs font-normal text-slate-400">متبقي</span></span>
          <span class="text-[10px] sm:text-xs text-slate-400 num">من ${fmt0.format(p.budget)}</span>
        </div>
        <div class="mt-2 w-full bg-[#1f2b27] rounded-full h-2 overflow-hidden"><div class="h-full rounded-full transition-all duration-300" style="width:${pc}%; background:${over ? '#f43f5e' : p.accent}"></div></div>
      </div>
      <div class="hidden sm:block text-xs text-slate-400 num">${p.note}</div>
    </div>`;
  }).join('');

  const chartData = [
    { label: 'الالتزامات الثابتة', val: m.fixedTotal, color: '#64748b' },
    ...(m.occasionsBudget > 0 ? [{ label: 'احتياطي المناسبات', val: m.occasionsBudget, color: '#ec4899' }] : []),
    ...(m.extraTempDeduction > 0 ? [{ label: 'سلف ومؤقتة', val: m.extraTempDeduction, color: '#f43f5e' }] : []),
    { label: 'الادخار', val: Math.max(0, m.netSavings), color: '#10b981' },
    { label: 'كاش الطوارئ', val: m.emergencyEffective, color: '#14b8a6' },
    { label: 'السيارة والتأمين', val: m.carBudget, color: '#0ea5e9' },
    { label: 'المشتريات', val: m.shoppingBase, color: '#a855f7' },
    { label: 'اليومي', val: m.dailyBudget, color: '#3b82f6' },
    { label: 'الأسبوعي', val: m.weeklyBudget, color: '#f59e0b' }
  ];
  const base = Math.max(1, m.effectiveIncome);
  if (window.Chart) {
    const ctx = document.getElementById('budget-chart').getContext('2d');
    const data = chartData.map(d => Number(d.val.toFixed(2)));
    if (budgetChart) {
      budgetChart.data.labels = chartData.map(d => d.label);
      budgetChart.data.datasets[0].data = data;
      budgetChart.data.datasets[0].backgroundColor = chartData.map(d => d.color);
      budgetChart.update();
    } else {
      budgetChart = new Chart(ctx, {
        type: 'doughnut',
        data: { labels: chartData.map(d => d.label), datasets: [{ data, backgroundColor: chartData.map(d => d.color), borderWidth: 2, borderColor: chartGap() }] },
        options: { responsive: true, maintainAspectRatio: false, cutout: '64%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `${c.label}: ${fmt2.format(c.parsed)} ر.س (${((c.parsed / Math.max(1, lastIncome)) * 100).toFixed(1)}%)` } } } }
      });
    }
  }
  lastIncome = base;
  document.getElementById('chart-legend').innerHTML = chartData.map(d => `
    <div class="flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${d.color}"></span><span class="truncate">${d.label}</span><span class="mr-auto font-semibold num text-white">${((d.val / base) * 100).toFixed(0)}%</span></div>`).join('');
}
let lastIncome = 1;

function renderInsights(m) {
  document.getElementById('ins-delivery').textContent = `${fmt2.format(m.deliveryTotal)} ر.س`;
  document.getElementById('ins-delivery-count').textContent = `${m.deliveryCount} طلبات في الفترة`;
  document.getElementById('ins-bnpl').textContent = `${fmt2.format(m.bnplTotal)} ر.س`;
  document.getElementById('ins-bnpl-count').textContent = `${m.bnplCount} دفعات في الفترة`;
  document.getElementById('ins-avg-daily').textContent = `${fmt2.format(m.avgDailyActual)} ر.س`;
  document.getElementById('ins-runway-detail').textContent = `مقارنة بالحد اليومي ${state.plan.dailyLimit} ر.س`;
  const periods = Object.entries(m.periodTotals).sort((a, b) => b[1] - a[1]);
  if (periods[0][1] > 0) {
    document.getElementById('ins-peak-time').textContent = periods[0][0];
    document.getElementById('ins-peak-sub').textContent = `${fmt2.format(periods[0][1])} ر.س في هذا الوقت`;
  } else {
    document.getElementById('ins-peak-time').textContent = 'بانتظار عملياتك';
    document.getElementById('ins-peak-sub').textContent = 'صباحاً / ظهراً / مساءً / ليلاً';
  }
  const cardRow = c => {
    const spent = m.spentByCard[c.id] || 0, lim = c.limit * m.M, pc = Math.min(100, (spent / Math.max(1, lim)) * 100);
    const badge = spent >= lim ? '<span class="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[11px] font-bold">تجاوز الحد</span>'
      : (pc >= 80 ? '<span class="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[11px] font-bold">وصلت 80%</span>' : '<span class="text-[11px] text-emerald-400">ضمن الحد</span>');
    return `<div class="surface-soft rounded-xl p-3 space-y-2">
      <div class="flex items-center justify-between gap-2"><div class="text-sm font-bold text-white">${c.holder ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[11px] ml-1">${esc(c.holder)}</span>` : ''}${esc(c.name)} <span class="text-xs text-slate-400 num">(*${esc(c.digits)})</span></div>${badge}</div>
      ${c.holder ? (() => { const last = state.transactions.find(t => t.kind === 'out' && t.cardId === c.id); return last ? `<div class="text-[11px] text-slate-400 num">آخر عملية: ${esc(last.merchant)} ${fmt2.format(last.amount)} ر.س · ${esc(last.date)}</div>` : ''; })() : ''}
      <div class="flex items-center justify-between text-xs text-slate-300 num"><span>المصروف: ${fmt2.format(spent)} ر.س</span><span>الحد: ${fmt0.format(lim)} ر.س</span></div>
      <div class="w-full bg-[#0e1412] rounded-full h-2 overflow-hidden"><div class="h-full rounded-full" style="width:${pc}%; background:${spent >= lim ? '#f43f5e' : (pc >= 80 ? '#f59e0b' : '#10b981')}"></div></div>
    </div>`;
  };
  const mine = state.cards.filter(c => !c.holder), others = state.cards.filter(c => c.holder);
  const sum = list => list.reduce((s, c) => s + (m.spentByCard[c.id] || 0), 0);
  document.getElementById('cards-list').innerHTML =
    (others.length ? `<div class="grid grid-cols-3 gap-2 text-center">${[['الكل', sum(state.cards)], ['أنا', sum(mine)], ['المسؤولين', sum(others)]].map(([l, v]) => `<div class="surface-soft rounded-xl p-2"><div class="text-[11px] text-slate-400">${l}</div><div class="text-sm font-bold text-white num">${fmt0.format(v)}</div></div>`).join('')}</div>` : '')
    + (others.length ? '<div class="text-xs font-bold text-slate-300 pt-1">بطاقاتي</div>' : '') + mine.map(cardRow).join('')
    + (others.length ? '<div class="text-xs font-bold text-amber-200 pt-2">بطاقات المسؤولين</div>' + others.map(cardRow).join('') : '');
  document.getElementById('categories-list').innerHTML = Object.entries(state.categoryBudgets).map(([key, cfg]) => {
    const spent = m.spentByCategory[key] || 0, lim = cfg.limit * m.M, pc = Math.min(100, (spent / Math.max(1, lim)) * 100), rem = lim - spent;
    return `<div class="space-y-1">
      <div class="flex items-center justify-between text-xs"><span class="font-semibold text-slate-200">${esc(cfg.label)}</span><span class="num ${rem < 0 ? 'text-rose-400 font-bold' : 'text-slate-400'}">${fmt2.format(spent)} / ${fmt0.format(lim)} ر.س</span></div>
      <div class="w-full bg-[#1f2b27] rounded-full h-2 overflow-hidden"><div class="h-full rounded-full" style="width:${pc}%; background:${rem < 0 ? '#f43f5e' : (pc >= 80 ? '#f59e0b' : '#34d399')}"></div></div>
    </div>`;
  }).join('');
  const leaks = Object.entries(m.smallMerchantMap).filter(([, i]) => i.count > 1).sort((a, b) => b[1].total - a[1].total).slice(0, 5);
  document.getElementById('leaks-list').innerHTML = leaks.length === 0
    ? '<div class="text-xs text-slate-500 py-4 text-center">ما فيه مشتريات صغيرة متكررة في هذه الفترة.</div>'
    : leaks.map(([name, info]) => `<div class="surface-soft rounded-xl px-3 py-2.5 flex items-center justify-between text-xs"><div><div class="font-bold text-white">${esc(name)}</div><div class="text-slate-400">تكررت ${info.count} مرة</div></div><span class="font-bold text-amber-300 num">${fmt2.format(info.total)} ر.س</span></div>`).join('');
  document.getElementById('archive-list').innerHTML = state.archives.length === 0
    ? '<div class="text-xs text-slate-500 py-4 text-center">ما فيه تقارير محفوظة. اضغط "حفظ التقرير" نهاية الفترة.</div>'
    : state.archives.map(ar => `<div class="surface-soft rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
        <div class="min-w-0"><div class="font-bold text-white">${esc(ar.label || ('دورة ' + ar.date))}</div><div class="text-slate-400">${Number(ar.txCount) || 0} عمليات · ادخار ${fmt2.format(ar.saved || 0)} ر.س${ar.income ? ` · دخل ${fmt0.format(ar.income)}` : ''}</div></div>
        <span class="font-bold text-emerald-400 num shrink-0">مصروف ${fmt2.format(ar.spent || 0)}</span></div>`).join('');
}

function renderTransactions(m) {
  const filter = document.getElementById('tx-filter').value;
  const list = document.getElementById('tx-list');
  let items = m.txs.filter(t => t.kind !== 'claim');
  if (filter === 'in' || filter === 'transfer') items = items.filter(t => t.kind === filter);
  else if (filter === 'out') items = items.filter(t => t.kind === 'out');
  else if (filter !== 'all') items = items.filter(t => t.kind === 'out' && t.bucket === filter);
  items.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
  if (!items.length) {
    list.innerHTML = `<div class="py-8 text-center text-xs text-slate-500">ما فيه عمليات في هذه الفترة. الصق رسالة بنك فوق، أو جرّب إحدى الرسائل الجاهزة.</div>`;
    return;
  }
  list.innerHTML = items.map(tx => {
    const isIn = tx.kind === 'in', isTr = tx.kind === 'transfer';
    const meta = BUCKET_META[tx.bucket] || BUCKET_META.daily;
    const catLbl = isIn ? (INCOME_CATS[tx.category] || 'إيداع') : isTr ? 'لا يُحسب صرفاً ولا دخلاً' : catLabel(tx.category);
    const fxBadge = tx.currency && tx.currency !== 'SAR' ? `<span class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px] num">${esc(tx.originalAmount)} ${esc(tx.currency)}${tx.fxApprox ? ' · تقريبي' : ''}</span>` : '';
    const srcBadge = (tx.source === 'shortcut' || tx.source === 'link') ? '<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px]">تلقائي</span>'
      : tx.source === 'ai' ? '<span class="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px]">بالمساعد</span>'
      : tx.source === 'sms' ? '<span class="px-1.5 py-0.5 rounded bg-white/10 text-slate-300 text-[10px]">SMS</span>' : '';
    return `<div class="py-3 flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-sm font-bold text-white truncate">${esc(tx.merchant)}</span>
          ${isIn ? '<span class="px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-300">إيداع</span>' : isTr ? '<span class="px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-500/25 text-slate-200">تحويل بين حساباتك</span>' : holderOf(tx) ? `<span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-500/20 text-amber-200">بطاقة ${esc(holderOf(tx))}</span>` : `<span class="px-2 py-0.5 rounded-md text-[11px] font-medium ${meta.badge}">${meta.label}</span>`}
          <span class="px-2 py-0.5 rounded-md text-[11px] bg-[#1c2623] text-slate-300">${esc(catLbl)}</span>
          ${fxBadge}${srcBadge}
        </div>
        <div class="text-[11px] text-slate-500 mt-0.5 num">${esc(tx.date)} · ${esc(tx.period || '')}</div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="text-sm font-bold num ${isIn ? 'text-emerald-400' : isTr ? 'text-slate-300' : 'text-rose-400'}">${isIn ? '+' : isTr ? '⇄' : '-'}${fmt2.format(tx.amount)} ر.س</span>
        <button type="button" data-edit-tx="${esc(tx.id)}" class="px-2 py-1 rounded-lg bg-[#1c2623] hover:bg-sky-500/20 hover:text-sky-300 text-[11px] text-slate-300 transition">تعديل</button>
        ${tx.kind === 'out' ? `<button type="button" data-to-ob="${esc(tx.id)}" class="px-2 py-1 rounded-lg bg-[#1c2623] hover:bg-emerald-500/20 hover:text-emerald-300 text-[11px] text-slate-300 transition">تحويل لالتزام</button>` : ''}
        <button type="button" data-del-tx="${esc(tx.id)}" class="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition" aria-label="حذف العملية"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
      </div>
    </div>`;
  }).join('');
}

// the latest installment message tells how much is still owed on that loan
function loanLeft(obId) {
  const t = state.transactions.filter(x => x.obligationId === obId && Number.isFinite(x.loanRemaining)).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0))[0];
  if (!t) return '';
  const ob = state.obligations.find(o => o.id === obId), months = ob && ob.amount ? Math.ceil(t.loanRemaining / ob.amount) : null;
  return `<span class="block text-[11px] text-amber-200/90 num">المتبقي ${fmt2.format(t.loanRemaining)} ر.س${months ? ` · تقريباً ${months} قسط` : ''}</span>`;
}
// what kind of monthly commitment it is, as people group them (loans, salaries of workers, children...)
const OB_TYPES = { loan: 'قرض / قسط', salaries: 'رواتب', kids: 'الأبناء', bills: 'فواتير', subs: 'اشتراكات', rent: 'إيجار', other: 'أخرى' };
function obType(ob) {
  if (OB_TYPES[ob.type]) return ob.type;
  const n = String(ob.name || '');
  if (/قرض|قسط|تمويل/.test(n)) return 'loan';
  if (/راتب|رواتب|عامل|عاملة|سائق|سواق|خادمة|قهوجي/.test(n)) return 'salaries';
  if (/مصروف|الأبناء|الاولاد|الأولاد|عيال/.test(n)) return 'kids';
  if (/فاتورة|كهرباء|مياه|جوال|إنترنت|انترنت|بنزين/.test(n)) return 'bills';
  if (/اشتراك|نادي|netflix|شاهد/i.test(n)) return 'subs';
  if (/إيجار|ايجار|سكن/.test(n)) return 'rent';
  return 'other';
}
// days until the next due date (0 = today), or null without a due day
function obDueIn(ob) {
  const d = Number(ob.dueDay); if (!(d >= 1 && d <= 31)) return null;
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let due = monthDate(today.getFullYear() * 12 + today.getMonth(), d);
  if (due < today) due = monthDate(today.getFullYear() * 12 + today.getMonth() + 1, d);
  return Math.round((due - today) / 864e5);
}
function renderPlan(m) {
  const typeSel = document.getElementById('new-ob-type');
  if (!typeSel.options.length) typeSel.innerHTML = Object.entries(OB_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  document.getElementById('plan-fixed-total').textContent = `${fmt2.format(m.fixedMonthly)} ر.س / شهر`;
  // grouped by type, each group sorted by due day, with the group's total
  const groups = {};
  state.obligations.forEach(ob => (groups[obType(ob)] = groups[obType(ob)] || []).push(ob));
  const order = Object.keys(OB_TYPES).filter(k => groups[k]);
  document.getElementById('obligations-list').innerHTML = order.map(k => {
    const list = groups[k].sort((a, b) => (Number(a.dueDay) || 99) - (Number(b.dueDay) || 99));
    const total = list.reduce((s, o) => s + Number(o.amount || 0), 0);
    return `<div class="flex items-center justify-between text-[11px] text-slate-400 px-1 pt-1"><span class="font-bold">${OB_TYPES[k]}</span><span class="num">${fmt2.format(total)} ر.س</span></div>` + list.map(ob => {
      const due = ob.paid ? null : obDueIn(ob);
      const dueTxt = Number(ob.dueDay) ? `يوم ${Number(ob.dueDay)} من كل شهر` : '';
      const soon = due === null ? '' : due === 0 ? '<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-200 text-[10px] font-bold">يستحق اليوم</span>'
        : due <= 3 ? `<span class="whitespace-nowrap px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 text-[10px] font-bold">${due === 1 ? 'بكرة' : `بعد ${due} أيام`}</span>` : '';
      return `
    <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl border ${ob.paid ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-[#19221f] border-[#24332e]'}">
      <label class="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1">
        <input type="checkbox" data-toggle-ob="${esc(ob.id)}" ${ob.paid ? 'checked' : ''} class="w-4 h-4 rounded accent-emerald-500" />
        <span class="min-w-0"><span class="block text-sm font-medium ${ob.paid ? 'line-through text-slate-500' : 'text-white'} break-words">${esc(ob.name)}</span>${dueTxt || soon ? `<span class="flex flex-wrap items-center gap-1.5 mt-0.5 text-[11px] text-slate-500 num">${dueTxt}${soon}</span>` : ''}${loanLeft(ob.id)}</span>
      </label>
      <button type="button" data-rename="ob:${esc(ob.id)}" class="p-1 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 shrink-0" aria-label="تعديل اسم الالتزام"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
      <div class="flex items-center gap-2 shrink-0">
        <label class="flex items-center gap-1 text-xs text-slate-400"><input data-ob-amount="${esc(ob.id)}" type="number" min="1" step="0.01" value="${esc(ob.amount)}" aria-label="مبلغ ${esc(ob.name)}" class="w-24 rounded-lg border border-[#263530] bg-[#0e1412] text-emerald-300 font-bold px-2 py-1 text-sm num" />ر.س</label>
        <button type="button" data-del-ob="${esc(ob.id)}" class="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition" aria-label="حذف الالتزام"><i data-lucide="x" class="w-4 h-4"></i></button>
      </div>
    </div>`; }).join('');
  }).join('') || '<p class="text-xs text-slate-500 text-center py-3">ما فيه التزامات. أضف القروض، ورواتب العمال، ومصروف الأبناء، والفواتير.</p>';
  document.getElementById('plan-temp-total').textContent = `${fmt2.format(m.tempTotal)} ر.س للفترة`;
  const occRem = Math.max(0, m.occasionsBudget - m.socialCoveredByReserve - m.spentByBucket.occasions);
  document.getElementById('occasions-support-note').textContent = `احتياطي المناسبات للفترة: ${fmt0.format(m.occasionsBudget)} ر.س · متبقي: ${fmt2.format(occRem)} ر.س` + (m.socialOverflow > 0 ? ` · فوق الاحتياطي: ${fmt2.format(m.socialOverflow)} ر.س` : '');
  const tempList = document.getElementById('temp-obligations-list');
  tempList.innerHTML = state.tempObligations.length === 0
    ? '<div class="text-xs text-slate-500 py-3 text-center">ما فيه شرهات أو التزامات مؤقتة حالياً.</div>'
    : state.tempObligations.map(t => {
      const tm = TEMP_TYPE_META[t.type] || TEMP_TYPE_META.temp;
      return `<div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border ${t.paid ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-[#19221f] border-rose-500/25'}">
        <label class="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1">
          <input type="checkbox" data-toggle-temp="${esc(t.id)}" ${t.paid ? 'checked' : ''} class="w-4 h-4 rounded accent-emerald-500" />
          <div class="min-w-0">
            <div class="text-sm font-medium ${t.paid ? 'line-through text-slate-500' : 'text-white'} truncate">${esc(t.name)}</div>
            <div class="flex items-center gap-1.5 mt-0.5"><span class="px-1.5 py-0.5 rounded text-[10px] ${tm.badge}">${tm.label}</span><span class="text-[11px] text-slate-400 num">${Number(t.monthsLeft) <= 1 ? 'هذه الدورة فقط' : `باقي ${Number(t.monthsLeft)} أشهر`}</span></div>
          </div>
        </label>
        <div class="flex items-center gap-1.5 shrink-0">
          <span class="text-sm font-bold num text-rose-300 ml-1">${fmt2.format(t.amount)} ر.س</span>
          <button type="button" data-rename="temp:${esc(t.id)}" class="p-1 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 shrink-0" aria-label="تعديل الالتزام المؤقت"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
          <button type="button" data-inc-temp="${esc(t.id)}" data-inc-val="50" class="px-1.5 py-0.5 rounded-md bg-[#263530] hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-bold num">+50</button>
          <button type="button" data-inc-temp="${esc(t.id)}" data-inc-val="100" class="px-1.5 py-0.5 rounded-md bg-[#263530] hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-bold num">+100</button>
          <button type="button" data-del-temp="${esc(t.id)}" class="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10" aria-label="حذف"><i data-lucide="x" class="w-4 h-4"></i></button>
        </div>
      </div>`;
    }).join('');

  const setIfIdle = (id, v) => { const el = document.getElementById(id); if (document.activeElement !== el) el.value = v; };
  setIfIdle('in-salary', state.salary);
  document.getElementById('in-track-only').checked = !!state.plan.trackOnly;
  document.getElementById('limits-section').classList.toggle('hidden', !!state.plan.trackOnly);
  const flexMode = state.plan.incomeMode === 'flex';
  document.getElementById('in-income-mode').value = flexMode ? 'flex' : 'salary';
  document.getElementById('salary-row').classList.toggle('hidden', flexMode);
  document.getElementById('flex-row').classList.toggle('hidden', !flexMode);
  if (flexMode) {
    const mm = computeMetrics(computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date()));
    const free = mm.effectiveIncome - mm.fixedTotal - mm.extraTempDeduction - mm.delegatedBudget;
    document.getElementById('flex-status').textContent = state.plan.flexStartDate
      ? `بدأت بـ ${fmt2.format(state.plan.flexStart || 0)} ر.س في ${state.plan.flexStartDate}. دخل هالشهر للحين ${fmt2.format(mm.effectiveIncome)}، وبعد الالتزامات يتبقى ${fmt2.format(free)}، يعني تقريباً ${fmt0.format(Math.max(0, free) / Math.max(1, mm.w.daysLeft))} ر.س باليوم للأيام الباقية.`
      : 'اكتب المبلغ واضغط "ابدأ من اليوم".';
  }
  setIfIdle('in-salary-day', state.plan.salaryDay);
  document.getElementById('in-weekend-shift').checked = (state.plan.weekendShift || 'saudi') !== 'none';
  document.getElementById('next-payday').textContent = nextPaydayText();
  document.getElementById('in-week-start').value = String(state.plan.weekStart);
  document.getElementById('in-year-start').value = String(state.plan.yearStartMonth);
  document.querySelectorAll('[data-nolimit]').forEach(c => {
    const k = c.dataset.nolimit, on = !!(state.plan.noLimit || {})[k];
    c.checked = on; document.getElementById(`sl-${k}`).disabled = on; document.getElementById(`sl-${k}`).classList.toggle('opacity-40', on);
    document.getElementById(`lbl-${k}`).classList.toggle('line-through', on);
  });
  setIfIdle('sl-daily', state.plan.dailyLimit);
  setIfIdle('sl-weekly', state.plan.weeklyLimit);
  setIfIdle('sl-shopping', state.plan.shoppingMonthly);
  setIfIdle('sl-car', state.plan.carMonthly);
  setIfIdle('sl-occasions', state.plan.occasionsMonthly);
  setIfIdle('sl-emergency', state.plan.emergencyMonthly);
  document.getElementById('lbl-daily').textContent = `${state.plan.dailyLimit} ر.س (${fmt0.format(state.plan.dailyLimit * 30)}/شهر)`;
  document.getElementById('lbl-weekly').textContent = `${state.plan.weeklyLimit} ر.س (${fmt0.format(state.plan.weeklyLimit * 4)}/شهر)`;
  document.getElementById('lbl-shopping').textContent = `${fmt0.format(state.plan.shoppingMonthly)} ر.س`;
  document.getElementById('lbl-car').textContent = `${fmt0.format(state.plan.carMonthly)} ر.س`;
  document.getElementById('lbl-occasions').textContent = `${fmt0.format(state.plan.occasionsMonthly)} ر.س`;
  document.getElementById('lbl-emergency').textContent = `${fmt0.format(state.plan.emergencyMonthly)} ر.س`;

  document.querySelectorAll('.boost-btn').forEach(btn => {
    const a = btn.dataset.boost === state.plan.emergencyBoost;
    btn.className = a ? 'boost-btn py-1.5 rounded-lg text-xs font-bold bg-emerald-500 text-slate-950 transition' : 'boost-btn py-1.5 rounded-lg text-xs font-medium text-slate-400 hover:text-white transition';
  });
  document.getElementById('boost-summary').textContent = `مساهمة الطوارئ في هذه الفترة: ${fmt2.format(m.emergencyEffective)} ر.س ← الوصول إلى ${fmt0.format(state.plan.emergencyGoal)} ر.س خلال ${m.monthsToEmergency.toFixed(1)} شهر.`;
}

// ---------- Edit anything that was added (one handler for every ✏️ button) ----------
// prompt() is plain but works the same in Safari and the home-screen app; Cancel leaves things as they were.
function ask(label, current) {
  const v = window.prompt(label, current ?? '');
  return v === null ? null : v.trim();
}
const askNum = (label, current) => { const v = ask(label, current); if (v === null) return null; const n = Number(toLatinDigits(v).replace(/,/g, '')); return Number.isFinite(n) && n >= 0 ? n : NaN; };
document.addEventListener('click', e => {
  const b = e.target.closest('[data-rename]'); if (!b) return;
  e.preventDefault();
  const [type, ...rest] = b.dataset.rename.split(':'); const id = rest.join(':');
  let done = false;
  if (type === 'ob') {
    const o = state.obligations.find(x => x.id === id); if (!o) return;
    const name = ask('اسم الالتزام', o.name); if (name === null) return;
    const types = Object.keys(OB_TYPES);
    const tAns = ask(`النوع:\n${types.map((k, i) => `${i + 1} = ${OB_TYPES[k]}`).join('\n')}`, String(types.indexOf(obType(o)) + 1)); if (tAns === null) return;
    const dAns = ask('يوم الاستحقاق في الشهر (1 إلى 31، أو فاضي)', o.dueDay || ''); if (dAns === null) return;
    if (name) o.name = name.slice(0, 50);
    const ti = Number(toLatinDigits(tAns)) - 1; if (types[ti]) o.type = types[ti];
    const dd = parseInt(toLatinDigits(dAns), 10); o.dueDay = dd >= 1 && dd <= 31 ? dd : null;
    done = true;
  } else if (type === 'temp') {
    const t = state.tempObligations.find(x => x.id === id); if (!t) return;
    const name = ask('اسم الالتزام المؤقت', t.name); if (name === null) return;
    const amount = askNum('المبلغ (ر.س)', t.amount); if (amount === null) return;
    const months = askNum('كم شهر باقي؟', t.monthsLeft || 1); if (months === null) return;
    if (name) t.name = name.slice(0, 60);
    if (amount > 0) t.amount = Math.round(amount * 100) / 100;
    if (months >= 1) t.monthsLeft = Math.round(months);
    done = true;
  } else if (type === 'goal') {
    const g = state.goals.find(x => x.id === id); if (!g) return;
    const name = ask('الاسم', g.name); if (name === null) return;
    const paid = askNum('كم تم سداده أو تجميعه؟', g.paid || 0); if (paid === null) return;
    if (name) g.name = name.slice(0, 60);
    if (paid >= 0) g.paid = Math.min(Number(g.target), Math.round(paid * 100) / 100);
    done = true;
  } else if (type === 'acc') {
    const a = (state.accounts || []).find(x => x.id === id); if (!a) return;
    const name = ask('اسم الحساب', a.name); if (name === null) return;
    const digits = ask('آخر أرقام الحساب (2 إلى 4 أرقام، أو فاضي)', a.digits || ''); if (digits === null) return;
    const types = Object.keys(ACCOUNT_TYPES);
    const tAns = ask(`النوع:\n${types.map((k, i) => `${i + 1} = ${ACCOUNT_TYPES[k]}`).join('\n')}`, String(types.indexOf(a.type) + 1)); if (tAns === null) return;
    if (name) a.name = name.slice(0, 40);
    const d = toLatinDigits(digits).replace(/\D/g, '').slice(-4); a.digits = d.length >= 2 ? d : null;
    const ti = Number(toLatinDigits(tAns)) - 1; if (types[ti]) a.type = types[ti];
    done = true;
  } else if (type === 'wish') {
    const it = (state.wishlist || []).find(x => x.id === id); if (!it) return;
    const name = ask('اسم المنتج', it.name); if (name === null) return;
    const store = ask('المتجر', it.store || ''); if (store === null) return;
    const url = ask('رابط المنتج (اختياري)', it.url || ''); if (url === null) return;
    if (name) it.name = name.slice(0, 60);
    it.store = store.slice(0, 40); it.url = url ? safeUrl(url) : '';
    done = true;
  } else if (type === 'rule') {
    const r = (state.merchantRules || {})[id]; if (!r) return;
    const name = ask('اسم المحل اللي يطلع لك', r.name || id); if (name === null) return;
    const buckets = Object.keys(BUCKET_META).filter(k => k !== 'fixed');
    const bAns = ask(`ينحسب من:\n${buckets.map((k, i) => `${i + 1} = ${BUCKET_META[k].label}`).join('\n')}`, String(Math.max(0, buckets.indexOf(r.bucket)) + 1)); if (bAns === null) return;
    if (name) r.name = name.slice(0, 40);
    const bi = Number(toLatinDigits(bAns)) - 1; if (buckets[bi]) r.bucket = buckets[bi];
    done = true;
  }
  if (done) { saveState(); renderAll(); showToast('تم الحفظ'); }
});

// ---------- Settings: one place that leads to everything you can change ----------
const SETTINGS = [
  ['الدخل', [
    ['نوع الدخل والراتب', 'banknote', 'plan', 'in-income-mode'],
    ['يوم الراتب وبداية الأسبوع', 'calendar', 'plan', 'in-salary-day'],
    ['دخل إضافي', 'plus-circle', 'goals', 'add-extra-form'],
  ]],
  ['الميزانية', [
    ['الحد اليومي والأسبوعي والصناديق', 'sliders-horizontal', 'plan', 'sl-daily'],
    ['الالتزامات الثابتة', 'receipt', 'plan', 'obligations-list'],
    ['الالتزامات المؤقتة والشرهات', 'clock', 'plan', 'temp-obligations-list'],
    ['فئات الصرف وحدودها', 'tags', 'plan', 'cats-editor'],
  ]],
  ['البطاقات والمحلات', [
    ['البطاقات ومع مين كل بطاقة', 'credit-card', 'plan', 'cards-editor'],
    ['أسماء المحلات المحفوظة', 'store', 'plan', 'rules-list'],
    ['أسعار العملات', 'coins', 'plan', 'fx-editor'],
  ]],
  ['الفلوس والأهداف', [
    ['الحسابات والمحافظ والأرصدة', 'landmark', 'wallet', 'accounts-list'],
    ['الأسهم', 'line-chart', 'wallet', 'holdings-list'],
    ['الديون والأهداف والسلف', 'target', 'goals', 'goals-list'],
    ['قائمة المشتريات والتخفيضات', 'tag', 'goals', 'wish-list'],
  ]],
  ['الربط والأمان', [
    ['ربط رسائل البنك والاختصار', 'link', 'bank', 'host-badge'],
    ['Siri', 'sparkles', 'bank', 'siri-box'],
    ['نسخة احتياطية واستيراد', 'download', 'plan', 'btn-export-json'],
  ]],
];
// actions that open something instead of jumping to a section
const SETTINGS_ACTIONS = () => [
  ['الإشعارات: وش يجيني', 'bell', 'notes'],
  ...(IS_CENTRAL ? [] : [['شارك تصنيفات المحلات', 'share-2', 'share'], ['التحديثات', 'refresh-cw', 'update']]),
  ...(IS_CENTRAL && HOST.owner ? [['مراجعة تصنيفات المستخدمين', 'inbox', 'review']] : []),
];
function openSettings() {
  const box = document.getElementById('settings-list');
  box.innerHTML = SETTINGS.map(([group, items]) => `<div class="space-y-1.5"><div class="text-[11px] font-bold text-slate-400 px-1">${group}</div>
    ${items.map(([label, icon, tab, target]) => `<button type="button" data-go-tab="${tab}" data-go-target="${target}" class="w-full flex items-center justify-between gap-2 rounded-xl surface-soft px-3 py-2.5 text-sm text-white text-right">
      <span class="flex items-center gap-2.5"><i data-lucide="${icon}" class="w-4 h-4 text-emerald-300"></i>${label}</span><i data-lucide="chevron-left" class="w-4 h-4 text-slate-500"></i></button>`).join('')}</div>`).join('')
    + (SETTINGS_ACTIONS().length ? `<div class="space-y-1.5"><div class="text-[11px] font-bold text-slate-400 px-1">أخرى</div>${SETTINGS_ACTIONS().map(([label, icon, act]) => `<button type="button" data-settings-act="${act}" class="w-full flex items-center justify-between gap-2 rounded-xl surface-soft px-3 py-2.5 text-sm text-white text-right">
      <span class="flex items-center gap-2.5"><i data-lucide="${icon}" class="w-4 h-4 text-sky-300"></i>${label}</span><i data-lucide="chevron-left" class="w-4 h-4 text-slate-500"></i></button>`).join('')}</div>` : '');
  document.getElementById('review-box').classList.add('hidden');
  document.getElementById('update-box').classList.add('hidden');
  document.getElementById('settings-modal').classList.remove('hidden');
  if (window.lucide) lucide.createIcons();
}
document.getElementById('btn-settings').addEventListener('click', openSettings);
document.getElementById('settings-close').addEventListener('click', () => document.getElementById('settings-modal').classList.add('hidden'));
document.getElementById('settings-list').addEventListener('click', e => {
  const act = e.target.closest('[data-settings-act]');
  if (act) {
    const a = act.dataset.settingsAct;
    if (a === 'notes') { document.getElementById('settings-modal').classList.add('hidden'); openNotes('prefs'); }
    else if (a === 'share') { document.getElementById('settings-modal').classList.add('hidden'); shareShops(); }
    else if (a === 'update') openUpdate(); else openReview();
    return;
  }
  const b = e.target.closest('[data-go-tab]'); if (!b) return;
  document.getElementById('settings-modal').classList.add('hidden');
  switchTab(b.dataset.goTab);
  setTimeout(() => {
    const el = document.getElementById(b.dataset.goTarget); if (!el) return;
    if (el.closest('.hidden')) { showToast('هذا يظهر بعد ما تجهّز ربط البنك فوق'); el.closest('section')?.scrollIntoView({ behavior: 'smooth' }); return; }
    const card = el.closest('.surface-card, .surface-soft, section > div') || el;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('ring-2', 'ring-emerald-400'); setTimeout(() => card.classList.remove('ring-2', 'ring-emerald-400'), 1800);
  }, 120);
});

// ---------- Shared shop categories ----------
// Every copy of the app can share the shop categories its owner chose with the main site, after
// showing exactly what goes (shop name as the bank writes it + category, nothing else). The main
// site's owner reviews them; approved ones come back to every copy and classify shops nobody there
// had to answer about.
const CENTRAL_ORIGIN = 'https://mizaniyati-smart.netlify.app';
const IS_LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const IS_CENTRAL = location.origin === CENTRAL_ORIGIN || (IS_LOCAL && !location.search.includes('as=copy'));
const CENTRAL_API = (IS_LOCAL ? location.origin : CENTRAL_ORIGIN) + '/api/merchants';
const SHARE_CATS = ['coffee', 'delivery', 'shopping', 'bnpl', 'car', 'other'];
const unsharedShops = () => Object.entries(state.merchantRules || {})
  .filter(([k, r]) => SHARE_CATS.includes(r.category) && !(state.sharedShops || []).includes(k));
function shareShops() {
  const items = unsharedShops();
  if (!items.length) { showToast('ما عندك محلات جديدة صنّفتها'); return; }
  const preview = items.slice(0, 12).map(([k, r]) => `${k} ← ${catLabel(r.category)}`).join('\n') + (items.length > 12 ? `\nو${items.length - 12} غيرها` : '');
  askConfirm(`مشاركة ${items.length} محل`, `بينرسل اسم المحل كما يكتبه البنك وتصنيفه بس. بدون مبالغ ولا تواريخ ولا أي شي عنك:\n\n${preview}`, async () => {
    try {
      const r = await fetch(CENTRAL_API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: items.map(([k, r]) => ({ name: k, category: r.category })) }) });
      if (!r.ok) throw new Error(String(r.status));
      state.sharedShops = [...new Set([...(state.sharedShops || []), ...items.map(([k]) => k)])].slice(-2000);
      state.shareAskedAt = Date.now(); saveState(); renderAll();
      showToast(`شكراً، أرسلت ${items.length} محل للمراجعة`);
    } catch (e) { showToast('تعذر الإرسال، جرّب بعدين'); }
  });
}
function renderShareAsk() {
  const box = document.getElementById('share-ask');
  const n = IS_CENTRAL ? 0 : unsharedShops().length;
  const due = Date.now() - (Number(state.shareAskedAt) || 0) > 30 * 864e5;
  box.classList.toggle('hidden', !(n >= 3 && due));
  if (n >= 3 && due) document.getElementById('share-ask-text').textContent = `صنّفت ${n} محلات. تبي تشاركها عشان يتعرّف عليها البرنامج عند غيرك بعد؟ ينرسل اسم المحل وتصنيفه بس.`;
}
document.getElementById('btn-share-now').addEventListener('click', shareShops);
document.getElementById('btn-share-later').addEventListener('click', () => { state.shareAskedAt = Date.now(); saveState(); renderAll(); });

async function openReview() {
  const box = document.getElementById('review-box');
  box.classList.remove('hidden'); box.innerHTML = '<p class="text-xs text-slate-400">جارٍ التحميل…</p>';
  try {
    const r = await api('/api/merchants?review=1'); if (!r.ok) throw new Error();
    const items = (await r.json()).items || [];
    box.innerHTML = `<div class="text-sm font-bold text-white">تصنيفات مقترحة (${items.length})</div>` + (items.length ? items.map(i => `<div class="surface-soft rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
      <span class="min-w-0"><strong class="text-white">${esc(i.name)}</strong> ← ${esc(catLabel(i.category))} <span class="text-slate-400 num">· ${i.votes} ${i.votes > 1 ? 'أشخاص' : 'شخص'}</span></span>
      <span class="flex gap-1.5"><button type="button" data-review="approve" data-norm="${esc(i.norm)}" data-cat="${esc(i.category)}" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-200 font-bold">اعتمد</button>
      <button type="button" data-review="reject" data-norm="${esc(i.norm)}" data-cat="${esc(i.category)}" class="px-2.5 py-1 rounded-lg bg-white/10 text-slate-300">ارفض</button></span></div>`).join('')
      : '<p class="text-xs text-slate-400">ما فيه اقتراحات جديدة.</p>');
  } catch (e) { box.innerHTML = '<p class="text-xs text-rose-300">تعذر التحميل.</p>'; }
}
document.getElementById('review-box').addEventListener('click', async e => {
  const b = e.target.closest('[data-review]'); if (!b) return;
  const r = await api('/api/merchants', { method: 'POST', json: { action: b.dataset.review, norm: b.dataset.norm, category: b.dataset.cat } });
  if (r.ok) { b.closest('.surface-soft').remove(); showToast(b.dataset.review === 'approve' ? 'اعتمدته، ويوصل لكل النسخ' : 'رفضته'); }
});

// approved categories from everyone: fetched at most once a day, used for shops still waiting for an answer
let sharedShops = (() => { try { return JSON.parse(localStorage.getItem('budget_shared_shops') || 'null'); } catch { return null; } })();
async function refreshSharedShops(force = false) {
  if (!force && sharedShops && Date.now() - sharedShops.at < 864e5) return;
  try {
    const r = await fetch(CENTRAL_API, { cache: 'no-store' }); if (!r.ok) return;
    sharedShops = { at: Date.now(), items: Object.fromEntries(((await r.json()).items || []).map(i => [i.norm, i.category])) };
    try { localStorage.setItem('budget_shared_shops', JSON.stringify(sharedShops)); } catch {}
    renderAll();
  } catch (e) {}
}
function applySharedShops() {
  const known = sharedShops?.items; if (!known) return;
  const changed = [];
  state.transactions.forEach(t => {
    if (t.kind !== 'out' || !t.needsCategory) return;
    const cat = known[normMerchant(t.merchantRaw || t.merchant)];
    if (!cat || !SHARE_CATS.includes(cat)) return;
    t.category = cat; t.bucket = t.obligationId ? t.bucket : bucketForCategory(cat, t.bucket);
    delete t.needsCategory; t.updatedAt = Date.now(); changed.push(t.id);
  });
  if (changed.length) saveState({ tx: changed });
}
window.__refreshSharedShops = refreshSharedShops; // used by the browser tests

// ---------- Updates (friends' copies) ----------
// Each copy is built from its own GitHub repository made from the public template. The template
// carries a GitHub workflow that copies the newest template code into that repository; Netlify then
// rebuilds the site on its own. The app only compares versions and opens that workflow's page.
const TEMPLATE_VERSION_URL = 'https://raw.githubusercontent.com/Salshammre/mizaniyati/main/VERSION';
let buildInfo = null, latestVersion = null;
async function checkForUpdate() {
  if (IS_CENTRAL && !location.search.includes('as=copy')) return;
  try {
    buildInfo = await (await fetch('/build-info.json', { cache: 'no-store' })).json();
    const r = await fetch((IS_LOCAL ? '/VERSION-template' : TEMPLATE_VERSION_URL) + '?t=' + Math.floor(Date.now() / 36e5), { cache: 'no-store' });
    if (r.ok) latestVersion = (await r.text()).trim();
  } catch (e) {}
  renderUpdateBanner();
}
const updateAvailable = () => !!(buildInfo?.version && latestVersion && /^\d{4}\.\d{2}\.\d{2}/.test(latestVersion) && latestVersion > buildInfo.version);
function updateUrl() {
  const repo = String(buildInfo?.repo || '').replace(/\.git$/, '');
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo) ? `${repo}/actions/workflows/update-from-template.yml` : '';
}
function renderUpdateBanner() {
  const show = updateAvailable() && ls.get('budget_update_dismissed') !== latestVersion;
  document.getElementById('update-banner').classList.toggle('hidden', !show);
  if (show) document.getElementById('update-text').textContent = 'فيه تحديث جديد للبرنامج. يوصل موقعك خلال دقيقتين، وبياناتك ما تتأثر.';
}
// iPhone only opens a page straight from a tap: no delay, and a plain link where possible
function startUpdate() {
  const url = updateUrl();
  if (!url) { openSettings(); openUpdate(); return; }
  showToast('في الصفحة اللي بتفتح: اضغط Run workflow ثم Run workflow الأخضر');
  // without "noopener" in the call, so a blocked popup can be told apart from an opened one
  const w = window.open(url, '_blank');
  if (w) { try { w.opener = null; } catch (e) {} } else location.href = url;
}
function openUpdate() {
  const box = document.getElementById('update-box'); box.classList.remove('hidden');
  const url = updateUrl();
  box.innerHTML = `<div class="text-sm font-bold text-white">التحديثات</div>
    <p class="text-xs text-slate-300 num">نسختك: ${esc(buildInfo?.version || 'غير معروفة')}${latestVersion ? ` · آخر نسخة: ${esc(latestVersion)}` : ''}</p>
    <p class="text-xs ${updateAvailable() ? 'text-violet-200' : 'text-emerald-300'}">${updateAvailable() ? 'فيه تحديث جديد.' : 'برنامجك على آخر نسخة.'}</p>
    <ol class="list-decimal list-inside text-[11px] text-slate-400 space-y-1 leading-relaxed">
      <li>اضغط الزر تحت، تفتح لك صفحة التحديث في GitHub (سجّل دخول إذا طلب).</li>
      <li>اضغط <strong>Run workflow</strong>، وبعدها الزر الأخضر <strong>Run workflow</strong>.</li>
      <li>بعد دقيقتين تقريباً سكّر البرنامج وافتحه، وبيكون محدّث. بياناتك ما تتأثر.</li>
    </ol>
    ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener" class="block w-full py-2 rounded-xl bg-violet-500 text-white text-xs font-bold text-center">افتح صفحة التحديث</a>
      <p class="text-[11px] text-slate-500">لو ما فتحت: افتح مستودعك في GitHub ← <strong>Actions</strong> ← <strong>تحديث من القالب</strong> ← <strong>Run workflow</strong>.</p>`
      : `<p class="text-[11px] text-amber-200">ما عرفت رابط مستودعك. افتح مستودعك في GitHub ← <strong>Actions</strong> ← <strong>تحديث من القالب</strong> ← <strong>Run workflow</strong>.</p>`}`;
}
document.getElementById('btn-update-now').addEventListener('click', startUpdate);
document.getElementById('btn-update-later').addEventListener('click', () => { ls.set('budget_update_dismissed', latestVersion || ''); renderUpdateBanner(); });

// ---------- Sale seasons + wishlist price tracking ----------
const VERDICT_STYLE = { real: 'bg-emerald-500/20 text-emerald-300', small: 'bg-amber-500/20 text-amber-200', fake: 'bg-rose-500/20 text-rose-300', unknown: 'bg-white/10 text-slate-300', none: 'bg-white/10 text-slate-300' };
const VERDICT_LABEL = { real: 'تخفيض حقيقي', small: 'تخفيض بسيط', fake: 'انتبه', unknown: 'نحتاج أسعار أكثر', none: 'بدون سعر' };
const safeUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' ? x.href : ''; } catch { return ''; } };
function renderDeals(m) {
  const a = seasonAlert(todayKey());
  const list = state.wishlist || [];
  const total = list.reduce((s, it) => s + Number((it.prices || []).slice(-1)[0]?.price || 0), 0);
  const fund = Math.max(0, m.shoppingTotal - m.spentByBucket.shopping);
  const banner = document.getElementById('season-alert');
  const s = a.now || (a.next && a.next.soon ? a.next : null);
  if (s) {
    const when = a.now ? (a.now.daysLeft === 0 ? 'اليوم آخر يوم فيها' : `شغّالة الحين، باقي ${a.now.daysLeft} يوم`) : (a.next.inDays === 1 ? 'تبدأ بكرة' : `تبدأ بعد ${a.next.inDays} يوم`);
    const wish = list.length ? `قائمتك فيها ${list.length} أغراض بـ ${fmt0.format(total)} ر.س، وصندوق المشتريات فيه ${fmt0.format(fund)} ر.س.` : 'أضف اللي تبي تشتريه لقائمة المشتريات وسجّل سعره الحين، عشان تعرف إذا التخفيض حقيقي.';
    document.getElementById('season-alert-text').textContent = `${s.name} ${when}. ${wish} ${a.now ? 'قبل ما تشتري سجّل السعر الحين وشوف الحكم.' : s.tip}`;
    banner.classList.remove('hidden');
  } else banner.classList.add('hidden');

  document.getElementById('seasons-list').innerHTML = [a.now && { ...a.now, inDays: 0 }, ...a.upcoming].filter(Boolean).slice(0, 4).map(x =>
    `<div class="flex items-center justify-between gap-2 text-xs"><span class="text-white font-medium">${esc(x.name)}</span><span class="num ${x.inDays === 0 ? 'text-emerald-300 font-bold' : x.inDays <= 21 ? 'text-amber-200' : 'text-slate-400'}">${x.inDays === 0 ? 'شغّالة الحين' : `بعد ${x.inDays} يوم`} · ${Number(x.start.slice(8))}/${Number(x.start.slice(5, 7))}</span></div>`).join('');

  document.getElementById('wish-list').innerHTML = list.length ? list.map(it => {
    const v = priceVerdict(it.prices || [], it.claimedWas || null);
    const url = safeUrl(it.url || '');
    const hist = (it.prices || []).slice(-4).map(p => `${Number(p.date.slice(8))}/${Number(p.date.slice(5, 7))}: ${fmt0.format(p.price)}`).join(' · ');
    return `<div class="surface-soft rounded-xl p-3 space-y-2">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0"><div class="text-sm font-bold text-white truncate">${esc(it.name)}</div>
          <div class="text-[11px] text-slate-400">${esc(it.store || '')}${url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="text-sky-300 underline">رابط المنتج</a>` : ''}</div></div>
        <div class="flex items-center gap-1.5 shrink-0">${v.current ? `<span class="text-base font-bold num text-white">${fmt0.format(v.current)}</span>` : ''}
          <button type="button" data-rename="wish:${esc(it.id)}" class="p-1 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 shrink-0" aria-label="تعديل المنتج"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
          <button type="button" data-wish-del="${esc(it.id)}" class="p-1 rounded-lg text-slate-500 hover:text-rose-400" aria-label="حذف"><i data-lucide="x" class="w-4 h-4"></i></button></div>
      </div>
      <div class="flex items-start gap-2"><span class="px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${VERDICT_STYLE[v.level]}">${VERDICT_LABEL[v.level]}</span><span class="text-[11px] text-slate-200">${esc(v.text)} ${esc((v.notes || []).join(' '))}</span></div>
      ${hist ? `<div class="text-[10px] text-slate-500 num">${hist}</div>` : ''}
      <div class="flex flex-wrap items-center gap-1.5">
        <input data-wish-price="${esc(it.id)}" type="number" min="0" step="0.01" inputmode="decimal" placeholder="سعر اليوم" aria-label="سعر اليوم" class="w-24 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1 text-xs num" />
        <input data-wish-was="${esc(it.id)}" type="number" min="0" step="0.01" inputmode="decimal" placeholder="قبل الخصم (اختياري)" aria-label="السعر قبل الخصم المكتوب في المتجر" class="w-32 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1 text-xs num" />
        <button type="button" data-wish-log="${esc(it.id)}" class="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-100 text-[11px] font-bold">سجّل السعر</button>
      </div>
    </div>`;
  }).join('') : '<p class="text-xs text-slate-500 text-center py-3">أضف أي شي ناوي تشتريه وسعره الحين. سجّل سعره كل أسبوع أو أسبوعين، ووقت التخفيض يقول لك إذا الخصم حقيقي ولا وهمي.</p>';
}
document.getElementById('add-wish-form').addEventListener('submit', e => {
  e.preventDefault();
  const name = document.getElementById('wish-name').value.trim(), price = parseFloat(document.getElementById('wish-price').value);
  if (!name) return;
  state.wishlist = state.wishlist || [];
  state.wishlist.push({ id: 'w_' + Date.now().toString(36), name: name.slice(0, 60), store: document.getElementById('wish-store').value.trim().slice(0, 40),
    url: safeUrl(document.getElementById('wish-url').value.trim()), prices: price > 0 ? [{ date: todayKey(), price }] : [], claimedWas: null });
  saveState(); renderAll(); e.target.reset(); showToast(`أُضيف "${name}" لقائمة المشتريات`);
});
document.getElementById('wish-list').addEventListener('click', e => {
  const del = e.target.closest('[data-wish-del]'), log = e.target.closest('[data-wish-log]');
  if (del) { state.wishlist = state.wishlist.filter(x => x.id !== del.dataset.wishDel); saveState(); renderAll(); return; }
  if (!log) return;
  const it = state.wishlist.find(x => x.id === log.dataset.wishLog); if (!it) return;
  const p = parseFloat(document.querySelector(`[data-wish-price="${CSS.escape(it.id)}"]`).value);
  const was = parseFloat(document.querySelector(`[data-wish-was="${CSS.escape(it.id)}"]`).value);
  if (!(p > 0)) { showToast('اكتب سعر اليوم'); return; }
  const today = todayKey();
  it.prices = (it.prices || []).filter(x => x.date !== today).concat({ date: today, price: p }).slice(-60);
  it.claimedWas = was > 0 ? was : null;
  saveState(); renderAll();
  const v = priceVerdict(it.prices, it.claimedWas);
  showToast(`${it.name}: ${VERDICT_LABEL[v.level]}`);
});
document.getElementById('btn-season-open').addEventListener('click', () => document.querySelector('.tab-btn[data-tab="goals"]').click());

function renderGoals(m) {
  const owedGoals = state.goals.filter(g => g.type !== 'lent'); // money others owe you is not your debt
  const totalTarget = owedGoals.reduce((s, g) => s + Number(g.target || 0), 0);
  const totalPaid = owedGoals.reduce((s, g) => s + Math.min(Number(g.target || 0), Number(g.paid || 0)), 0);
  document.getElementById('goals-total-target').textContent = `${fmt2.format(totalTarget)} ر.س`;
  document.getElementById('goals-total-paid').textContent = `تم سداد / تجميع: ${fmt2.format(totalPaid)} ر.س`;
  document.getElementById('goals-total-rem').textContent = `${fmt2.format(Math.max(0, totalTarget - totalPaid))} ر.س`;
  document.getElementById('goals-total-hint').textContent = `${owedGoals.filter(g => Number(g.paid || 0) < Number(g.target)).length} بنود مفتوحة`;
  document.getElementById('extra-income-total').textContent = `${fmt2.format(m.extraIncomeTotal)} ر.س`;
  document.getElementById('extra-income-count').textContent = `${m.extras.length} مبالغ مسجلة`;
  renderLoans();
  const shownGoals = state.goals.filter(g => g.type !== 'lent' && g.type !== 'debt');
  document.getElementById('goals-list').innerHTML = shownGoals.length === 0
    ? '<div class="text-xs text-slate-500 py-4 text-center">ما فيه أهداف حالياً. السلف والديون صارت في قسم «السلف» فوق.</div>'
    : shownGoals.map(g => {
      const gm = GOAL_TYPE_META[g.type] || GOAL_TYPE_META.custom;
      const rem = Math.max(0, Number(g.target) - Number(g.paid || 0));
      const pc = Math.min(100, (Number(g.paid || 0) / Math.max(1, Number(g.target))) * 100);
      const done = rem <= 0;
      return `<div class="surface-soft rounded-xl p-3.5 space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0"><span class="text-sm font-bold ${done ? 'text-emerald-400 line-through' : 'text-white'} truncate">${esc(g.name)}</span><span class="px-2 py-0.5 rounded text-[10px] font-medium ${gm.badge}">${gm.label}</span><button type="button" data-rename="goal:${esc(g.id)}" class="p-1 rounded-lg text-slate-500 hover:text-white hover:bg-white/10 shrink-0" aria-label="تعديل اسم الهدف"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button></div>
          <button type="button" data-del-goal="${esc(g.id)}" class="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10" aria-label="حذف الهدف"><i data-lucide="x" class="w-4 h-4"></i></button>
        </div>
        <div class="flex items-center justify-between text-xs num gap-2 flex-wrap"><span class="text-slate-300">المُسدّد: <strong class="text-white">${fmt2.format(g.paid || 0)}</strong> من <input data-goal-target="${esc(g.id)}" type="number" min="1" step="1" value="${esc(g.target)}" aria-label="المبلغ المستهدف" class="w-24 rounded-md border border-[#263530] bg-[#0e1412] text-white px-1.5 py-0.5 text-xs num" /> ر.س</span><span class="${done ? 'text-emerald-400 font-bold' : 'text-amber-300'}">${done ? 'مكتمل' : `باقي ${fmt2.format(rem)} ر.س`}</span></div>
        <div class="w-full bg-[#0e1412] rounded-full h-2 overflow-hidden"><div class="h-full rounded-full" style="width:${pc}%; background:${done ? '#10b981' : gm.bar}"></div></div>
        ${done ? '' : `<div class="flex flex-wrap items-center gap-1.5 pt-1">
          <button type="button" data-pay-goal="${esc(g.id)}" data-pay-val="250" class="px-2 py-1 rounded-lg bg-[#263530] hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-bold num">+250</button>
          <button type="button" data-pay-goal="${esc(g.id)}" data-pay-val="500" class="px-2 py-1 rounded-lg bg-[#263530] hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-bold num">+500</button>
          <button type="button" data-pay-goal="${esc(g.id)}" data-pay-val="full" class="mr-auto px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-300 text-[11px] font-bold">إغلاق بالكامل</button>
        </div>`}
        ${g.type === 'debt' || g.type === 'lent' ? `<div class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#1f2b27]">
          <input data-loan-amt="${esc(g.id)}" type="number" min="1" step="0.01" inputmode="decimal" placeholder="مبلغ" aria-label="مبلغ السلفة" class="w-24 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1 text-xs num" />
          ${g.type === 'debt'
            ? `<button type="button" data-loan="borrow" data-goal="${esc(g.id)}" class="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[11px] font-bold">تسلّفت منه</button>`
            : `<button type="button" data-loan="lend" data-goal="${esc(g.id)}" class="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 text-[11px] font-bold">سلّفته زيادة</button>
               <button type="button" data-loan="back" data-goal="${esc(g.id)}" class="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-bold">رجّع لي</button>`}
          <span class="text-[10px] text-slate-500">${g.type === 'debt' ? 'يزيد الدين ويدخل حسابك، وما ينحسب دخل' : 'يطلع من حسابك وما ينحسب صرف'}</span>
        </div>` : ''}
      </div>`;
    }).join('');
  document.getElementById('extra-income-list').innerHTML = m.extras.length === 0
    ? '<div class="text-xs text-slate-500 py-3 text-center">ما فيه دخل إضافي في هذه الفترة.</div>'
    : m.extras.map(ex => `<div class="surface-soft rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
        <div class="min-w-0"><div class="font-bold text-white truncate">${esc(ex.source)}</div><div class="text-slate-400 mt-0.5">${esc(ex.date)} · وُجّه إلى: <span class="text-emerald-300">${esc(EXTRA_TARGET_LABELS[ex.target] || ex.target)}</span></div></div>
        <div class="flex items-center gap-2 shrink-0"><span class="font-bold text-emerald-400 num">+${fmt2.format(ex.amount)} ر.س</span><button type="button" data-del-extra="${esc(ex.id)}" class="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10" aria-label="حذف"><i data-lucide="x" class="w-4 h-4"></i></button></div>
      </div>`).join('');
  updateSmartAnalyzer(m);
}

function updateSmartAnalyzer(m) {
  const metrics = m || computeMetrics(getWindow());
  const amount = Math.max(100, parseFloat(document.getElementById('sa-amount').value) || 0);
  const months = Math.max(1, parseInt(document.getElementById('sa-months').value, 10) || 1);
  const monthly = amount / months;
  document.getElementById('sa-monthly').textContent = `${fmt2.format(monthly)} ر.س`;
  const M = metrics.M;
  const capacity = Math.max((Math.max(0, metrics.netSavings) + metrics.emergencyEffective) / M,
    state.salary - metrics.fixedMonthly - state.plan.dailyLimit * 30 - state.plan.weeklyLimit * 4 - state.plan.carMonthly - state.plan.shoppingMonthly - state.plan.occasionsMonthly);
  const v = document.getElementById('sa-verdict');
  if (monthly <= capacity) {
    v.className = 'text-xs text-emerald-300';
    v.textContent = `مناسب لقدرتك الادخارية بعد تصفير الديون (~${fmt0.format(capacity)} ر.س/شهر).`;
  } else {
    v.className = 'text-xs text-amber-300';
    v.textContent = `أعلى من قدرتك (~${fmt0.format(capacity)} ر.س/شهر) بـ ${fmt0.format(monthly - capacity)} ر.س/شهر. المدة الأنسب: ${Math.ceil(amount / Math.max(1, capacity))} شهراً.`;
  }
}

// A new salary month starts every obligation as unpaid again. Ticks made on or after the day the
// salary landed belong to the new month and are kept. The first run only remembers the month.
function rollObligationsIfNewMonth() {
  const start = computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date()).startKey;
  if (!state.obligationsCycle) { state.obligationsCycle = start; return false; }
  if (start <= state.obligationsCycle) return false;
  const since = parseKey(start).getTime();
  let n = 0;
  for (const o of [...state.obligations, ...state.tempObligations]) {
    if (o.paid && !(Number(o.paidAt) >= since)) { o.paid = false; o.paidAt = null; n++; }
  }
  state.obligationsCycle = start;
  saveState();
  if (n) setTimeout(() => showToast(`بدأ شهر جديد: رجعت ${n} التزامات لغير مدفوعة`), 600);
  return true;
}

// Moving money between your own accounts (bank to bank, charging a wallet) arrives as a debit in one
// and a deposit in the other. Asked once; "yes" keeps one transfer, so it is neither spending nor income.
function accName(id) { return (state.accounts || []).find(a => a.id === id)?.name || 'حساب'; }
function renderPairReview() {
  const box = document.getElementById('pair-review');
  const pairs = findTransferPairs(state).slice(0, 4);
  box.classList.toggle('hidden', !pairs.length);
  if (!pairs.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="text-sm font-bold text-violet-200">تحويل بين حساباتك؟</div>
    <p class="text-xs text-slate-300">طلع خصم من حساب، ووصل نفس المبلغ لحساب ثاني لك. إذا كان تحويل منك لنفسك يصير عملية وحدة، فما ينحسب صرف ولا دخل.</p>` +
    pairs.map(([o, i]) => `<div class="surface-soft rounded-xl p-3 space-y-2">
      <div class="text-xs text-white num">${fmt2.format(i.amount)} ر.س: من <strong>${esc(accName(accountOf(o, state)))}</strong> ← إلى <strong>${esc(accName(accountOf(i, state)))}</strong> <span class="text-slate-400">· ${esc(o.date || '')}${o.amount - i.amount > 0.009 ? ` · ورسوم ${fmt2.format(o.amount - i.amount)}` : ''}</span></div>
      <div class="flex flex-wrap gap-1.5">
        <button type="button" data-pair-yes="${esc(o.id)}|${esc(i.id)}" class="px-2.5 py-1 rounded-lg bg-violet-500/25 hover:bg-violet-500/35 text-violet-100 text-[11px] font-bold">نعم، تحويل لنفسي</button>
        <button type="button" data-pair-no="${esc(o.id)}|${esc(i.id)}" class="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-bold">لا، عمليتين مختلفتين</button>
      </div></div>`).join('');
}
document.getElementById('pair-review').addEventListener('click', e => {
  const yes = e.target.closest('[data-pair-yes]'), no = e.target.closest('[data-pair-no]');
  const ids = (yes?.dataset.pairYes || no?.dataset.pairNo || '').split('|'); if (ids.length !== 2) return;
  const o = state.transactions.find(t => t.id === ids[0]), i = state.transactions.find(t => t.id === ids[1]); if (!o || !i) return;
  if (no) {
    [o, i].forEach(t => { t.pairResolved = true; t.updatedAt = Date.now(); });
    saveState({ tx: [o.id, i.id] }); renderAll(); showToast('تمام، تظل عمليتين'); return;
  }
  const from = accountOf(o, state), to = accountOf(i, state);
  const fee = Math.round(((Number(o.amount) || 0) - (Number(i.amount) || 0)) * 100) / 100;
  Object.assign(o, { amount: Number(i.amount), kind: 'transfer', accountId: from, fromAccountId: from, toAccountId: to, toAccountConfirmed: true, ewallet: null, savings: null, invest: null, external: false,
    category: 'transfer', bucket: null, merchant: `تحويل إلى ${accName(to)}`, needsCategory: undefined, pairResolved: true, updatedAt: Date.now() });
  if (!Number.isFinite(o.balanceAfter) && Number.isFinite(i.balanceAfter)) o.toBalanceAfter = i.balanceAfter;
  saveState({ tx: [o.id] });
  deleteTransactions([i.id]);
  // what did not arrive is the fee: it was spent
  if (fee > 0.009) addTransaction({ kind: 'out', amount: fee, merchant: 'رسوم التحويل', category: 'other', bucket: 'daily', accountId: from, date: o.date, cardId: o.cardId }, { silent: true });
  renderAll();
  showToast(`صار تحويل ${fmt2.format(o.amount)} ر.س من ${accName(from)} إلى ${accName(to)}${fee > 0.009 ? ` ورسوم ${fmt2.format(fee)}` : ''}`);
});
function renderDupReview() {
  const box = document.getElementById('dup-review');
  const byId = new Map(state.transactions.map(t => [t.id, t]));
  const items = state.transactions.filter(t => t.possibleDupOf && !t.dupResolved && byId.has(t.possibleDupOf));
  box.classList.toggle('hidden', !items.length);
  if (!items.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="text-sm font-bold text-sky-200">عملية وصلت مرتين؟</div>
    <p class="text-xs text-slate-300">إشعار Wallet ورسالة البنك أحياناً يوصلون لنفس الشراء. إذا شريت مرتين فعلاً اضغط "عمليتين".</p>` +
    items.map(t => {
      const o = byId.get(t.possibleDupOf);
      const mins = Math.max(1, Math.round(Math.abs((t.createdAt || 0) - (o.createdAt || 0)) / 60000));
      return `<div class="surface-soft rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
        <div class="text-xs text-white num">${fmt2.format(t.amount)} ر.س · ${esc(/^عملية بنكية$/.test(o.merchant) ? t.merchant : o.merchant)} <span class="text-slate-400">· بفرق ${mins} دقيقة</span></div>
        <div class="flex gap-1.5">
          <button type="button" data-dup-same="${esc(t.id)}" class="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-100 text-[11px] font-bold">نفس العملية</button>
          <button type="button" data-dup-two="${esc(t.id)}" class="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-bold">عمليتين</button>
        </div></div>`;
    }).join('');
}
document.getElementById('dup-review').addEventListener('click', e => {
  const same = e.target.closest('[data-dup-same]'), two = e.target.closest('[data-dup-two]');
  const id = (same || two)?.dataset.dupSame || (same || two)?.dataset.dupTwo; if (!id) return;
  const t = state.transactions.find(x => x.id === id); if (!t) return;
  if (two) { t.dupResolved = true; t.updatedAt = Date.now(); saveState({ tx: [t.id] }); renderAll(); showToast('تمام، تظل عمليتين'); return; }
  const o = state.transactions.find(x => x.id === t.possibleDupOf);
  if (o) {
    // keep the record, with whatever the bank SMS added
    const generic = m => !m || /^عملية بنكية$|^AlRajhi|bank$/i.test(m);
    if (!o.accountDigits && t.accountDigits) o.accountDigits = t.accountDigits;
    if (!Number.isFinite(o.balanceAfter) && Number.isFinite(t.balanceAfter)) o.balanceAfter = t.balanceAfter;
    if (generic(o.merchant) && !generic(t.merchant)) o.merchant = t.merchant;
    o.updatedAt = Date.now(); saveState({ tx: [o.id] });
  }
  deleteTransactions([t.id]); renderAll(); showToast(`انحذفت المكررة، وتظل عملية وحدة ${fmt2.format(t.amount)} ر.س`);
});

// Shops the name didn't explain: one question per shop, the answer becomes a saved rule and fixes
// every purchase from it, past and future.
// Purchases whose message named no shop: ask for the name, one at a time (recent ones only)
function renderNoShop() {
  const box = document.getElementById('noshop-ask');
  const since = keyOf(addDays(new Date(), -30));
  const list = state.transactions.filter(t => t.kind === 'out' && !isShopKey(t.merchant) && !t.noShopSkipped && (t.date || '') >= since)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0));
  box.classList.toggle('hidden', !list.length);
  if (!list.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="text-sm font-bold text-sky-200">عمليات بدون اسم محل (${list.length})</div>
    <p class="text-xs text-slate-300">رسالة البنك ما ذكرت وين صرفت. اكتب اسم المحل وأحفظه للعملية.</p>` +
    list.slice(0, 3).map(t => `<div class="surface-soft rounded-xl p-3 space-y-2">
      <div class="flex items-center justify-between gap-2 text-xs"><span class="font-bold text-white num">${fmt2.format(Number(t.amount) || 0)} ر.س</span><span class="text-slate-400 num">${esc(t.date || '')}${t.hour != null ? ` · الساعة ${t.hour}` : ''}</span></div>
      ${t.raw ? `<p class="text-[11px] text-slate-400 chat-text break-words">${esc(String(t.raw).slice(0, 220))}</p>` : ''}
      <div class="flex gap-2"><input data-noshop-input="${esc(t.id)}" type="text" maxlength="40" placeholder="اسم المحل" class="flex-1 min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2.5 py-1.5 text-xs" />
        <button type="button" data-noshop-save="${esc(t.id)}" class="px-3 rounded-lg bg-sky-500 text-slate-950 text-xs font-bold shrink-0">حفظ</button>
        <button type="button" data-noshop-skip="${esc(t.id)}" class="px-2.5 rounded-lg bg-white/10 text-slate-300 text-xs shrink-0">تخطي</button></div>
    </div>`).join('');
}
document.getElementById('noshop-ask').addEventListener('click', e => {
  const save = e.target.closest('[data-noshop-save]'), skip = e.target.closest('[data-noshop-skip]');
  const id = save?.dataset.noshopSave || skip?.dataset.noshopSkip; if (!id) return;
  const t = state.transactions.find(x => x.id === id); if (!t) return;
  if (skip) { t.noShopSkipped = true; t.updatedAt = Date.now(); saveState({ tx: [t.id] }); renderAll(); return; }
  const name = document.querySelector(`[data-noshop-input="${CSS.escape(id)}"]`).value.trim().slice(0, 40);
  if (!name) { showToast('اكتب اسم المحل'); return; }
  const rule = (state.merchantRules || {})[normMerchant(name)];
  const cat = rule?.category || recognizeMerchant(name).category || detectCategory(name);
  t.merchant = rule?.name || recognizeMerchant(name).name || name; delete t.merchantRaw;
  if (cat && cat !== 'other') { t.category = cat; t.bucket = t.obligationId ? t.bucket : bucketForCategory(cat, t.bucket); delete t.needsCategory; }
  else t.needsCategory = true;
  t.updatedAt = Date.now(); saveState({ tx: [t.id] }); renderAll(); showToast(`انحفظت باسم «${t.merchant}»`);
});
function renderCatQuestions() {
  const box = document.getElementById('cat-questions');
  const rules = state.merchantRules || {};
  const groups = new Map();
  for (const t of state.transactions) {
    if (t.kind !== 'out' || !t.needsCategory || !isShopKey(t.merchant)) continue;
    const k = normMerchant(isShopKey(t.merchantRaw) ? t.merchantRaw : t.merchant);
    if (!k || rules[k] || rules[normMerchant(t.merchant)]) continue;
    const g = groups.get(k) || { key: k, name: t.merchant, count: 0, total: 0 };
    g.count++; g.total += Number(t.amount) || 0; groups.set(k, g);
  }
  const list = [...groups.values()].slice(0, 5);
  box.classList.toggle('hidden', !list.length);
  if (!list.length) { box.innerHTML = ''; return; }
  const cats = outCategoryEntries().filter(([k]) => k !== 'bills' && k !== 'other');
  box.innerHTML = `<div class="text-sm font-bold text-emerald-200">محلات جديدة: وش نوعها؟</div>
    <p class="text-xs text-slate-300">ما قدرت أعرفها من الاسم. اختر مرة وحدة، وكل عمليات المحل الجاية تتصنّف لحالها.</p>` +
    list.map(g => `<div class="surface-soft rounded-xl p-3 space-y-2">
      <div class="flex items-center justify-between gap-2 text-xs"><span class="font-bold text-white truncate">${esc(g.name)}</span><span class="text-slate-400 num shrink-0">${g.count} عملية · ${fmt2.format(g.total)} ر.س</span></div>
      <div class="flex flex-wrap gap-1.5">${cats.map(([k, label]) => `<button type="button" data-catq="${esc(g.key)}" data-cat="${esc(k)}" class="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-emerald-500/25 text-white text-[11px]">${esc(label)}</button>`).join('')}
        <button type="button" data-catq="${esc(g.key)}" data-cat="other" class="px-2.5 py-1 rounded-lg text-slate-400 hover:text-white text-[11px]">أخرى</button></div>
    </div>`).join('');
}
document.getElementById('cat-questions').addEventListener('click', e => {
  const b = e.target.closest('[data-catq]'); if (!b) return;
  const key = b.dataset.catq, category = b.dataset.cat;
  const changed = [];
  let name = null;
  state.transactions.forEach(t => {
    if (t.kind !== 'out' || normMerchant(t.merchantRaw || t.merchant) !== key) return;
    name = name || t.merchant;
    t.category = category; t.bucket = t.obligationId ? t.bucket : bucketForCategory(category, t.bucket);
    delete t.needsCategory; t.updatedAt = Date.now(); changed.push(t.id);
  });
  state.merchantRules = { ...(state.merchantRules || {}), [key]: { name: name || key, category } };
  if (changed.length) saveState({ tx: changed });
  saveState(); renderAll();
  showToast(`${name || 'المحل'} صار «${catLabel(category)}»، ويتذكره للعمليات الجاية`);
});

let wizardShown = false;
function renderStartBanner() {
  const fresh = !(Number(state.salary) > 0) && state.plan.incomeMode !== 'flex' && !(state.obligations || []).length;
  document.getElementById('start-banner').classList.toggle('hidden', !fresh || !!state.onboarded);
  // the very first time, the questions open by themselves; after "later" there's the banner
  if (fresh && !state.onboarded && !wizardShown) { wizardShown = true; setTimeout(openWizard, 400); }
}
document.getElementById('btn-start-setup').addEventListener('click', () => openWizard());

// ---------- First use: a few questions instead of someone else's numbers ----------
// Income (fixed salary or variable), the salary day and its weekend rule, daily and weekly limits
// (with a suggestion from the income), and fixed monthly obligations. Everything stays editable in ⚙️.
const wiz = { step: 0, data: {} };
const round5 = n => Math.max(5, Math.round(n / 5) * 5);
const inputCls = 'w-full rounded-xl border border-[#263530] bg-[#0e1412] text-white px-3 py-2 text-sm num';
function wizSteps() {
  const d = wiz.data;
  const steps = [
    { title: 'وش نوع دخلك؟', html: () => `
      <label class="flex items-start gap-3 surface-soft rounded-xl p-3 cursor-pointer"><input type="radio" name="wz-mode" value="salary" ${d.mode !== 'flex' ? 'checked' : ''} class="mt-1 accent-emerald-500">
        <span><span class="block text-sm font-bold text-white">راتب شهري ثابت</span><span class="block text-xs text-slate-400">موظف، ينزل لك راتب كل شهر.</span></span></label>
      <label class="flex items-start gap-3 surface-soft rounded-xl p-3 cursor-pointer"><input type="radio" name="wz-mode" value="flex" ${d.mode === 'flex' ? 'checked' : ''} class="mt-1 accent-emerald-500">
        <span><span class="block text-sm font-bold text-white">دخل متغير</span><span class="block text-xs text-slate-400">عمل حر أو تجارة: تبدأ من اللي معك الحين، وكل إيداع ينضاف.</span></span></label>`,
      read: f => { d.mode = f.querySelector('[name=wz-mode]:checked')?.value || 'salary'; } },
  ];
  if (d.mode === 'flex') steps.push({ title: 'كم معك الحين؟', html: () => `
      <label class="block text-xs text-slate-300">المبلغ اللي عندك اليوم (ر.س)<input id="wz-start" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(d.start ?? '')}" class="${inputCls} mt-1" placeholder="مثلاً 4000"></label>
      <p class="text-[11px] text-slate-500">يبدأ حساب الشهر من هالمبلغ، وأي إيداع توصلك رسالته بعدها ينضاف دخل.</p>`,
    read: f => { const v = Number(f.querySelector('#wz-start').value); if (!(v >= 0) || f.querySelector('#wz-start').value === '') return 'اكتب المبلغ'; d.start = v; } });
  else steps.push({ title: 'راتبك', html: () => `
      <label class="block text-xs text-slate-300">صافي الراتب الشهري (ر.س) <span class="text-slate-500">· اختياري</span><input id="wz-salary" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(d.salary || '')}" class="${inputCls} mt-1" placeholder="اتركه فاضي إذا ما تبي تحدده الحين"></label>
      <label class="block text-xs text-slate-300">يوم نزول الراتب في الشهر<input id="wz-day" type="number" inputmode="numeric" min="1" max="31" value="${esc(d.day ?? 27)}" class="${inputCls} mt-1"></label>
      <label class="flex items-start gap-2 text-xs text-slate-300"><input id="wz-shift" type="checkbox" ${d.shift !== false ? 'checked' : ''} class="mt-0.5 accent-emerald-500"> لو صادف الجمعة ينزل الخميس، ولو صادف السبت ينزل الأحد</label>
      <label class="block text-xs text-slate-300">كم معك من الفترة اللي فاتت؟ <span class="text-slate-500">· اختياري</span><input id="wz-carry" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(d.carry || '')}" class="${inputCls} mt-1" placeholder="مثلاً 3000"></label>
      <p class="text-[11px] text-slate-500">الشهر في البرنامج يبدأ من يوم نزول الراتب لين الراتب الجاي. لو ما كتبت الراتب، البرنامج يحسب دخلك من إيداعات البنك اللي توصله، وتقدر تضيفه بعدين من ⚙️.</p>`,
    read: f => {
      const s = Number(f.querySelector('#wz-salary').value), day = Number(f.querySelector('#wz-day').value);
      if (f.querySelector('#wz-salary').value !== '' && !(s >= 0)) return 'اكتب الراتب بالأرقام أو اتركه فاضي';
      if (!(day >= 1 && day <= 31)) return 'يوم الراتب من 1 إلى 31';
      d.salary = s > 0 ? s : 0; d.day = Math.round(day); d.shift = f.querySelector('#wz-shift').checked;
      const c = Number(f.querySelector('#wz-carry').value); d.carry = c > 0 ? c : 0;
    } });
  const income = d.mode === 'flex' ? Number(d.start) || 0 : Number(d.salary) || 0;
  const sugDaily = income ? round5(income * 0.15 / 30) : 50, sugWeekly = income ? round5(income * 0.1 / 4.33) : 200;
  steps.push({ title: 'كيف تبي تستخدم البرنامج؟', html: () => `
      <label class="flex items-start gap-3 surface-soft rounded-xl p-3 cursor-pointer"><input type="radio" name="wz-use" value="track" ${d.use === 'track' ? 'checked' : ''} class="mt-1 accent-emerald-500">
        <span><span class="block text-sm font-bold text-white">أتتبع مصاريفي بس</span><span class="block text-xs text-slate-400">أشوف كم صرفت ووين، أنا والعمال أو اللي معهم بطاقاتي. بدون حدود.</span></span></label>
      <label class="flex items-start gap-3 surface-soft rounded-xl p-3 cursor-pointer"><input type="radio" name="wz-use" value="budget" ${d.use !== 'track' ? 'checked' : ''} class="mt-1 accent-emerald-500">
        <span><span class="block text-sm font-bold text-white">أبي أدير ميزانيتي</span><span class="block text-xs text-slate-400">حد يومي وأسبوعي، واللي يتبقى من اليوم يترحّل.</span></span></label>`,
    read: f => { d.use = f.querySelector('[name=wz-use]:checked')?.value || 'budget'; } });
  if (d.use !== 'track') steps.push({ title: 'كم تصرف؟', html: () => `
      <label class="block text-xs text-slate-300">الحد اليومي (أكل، قهوة، مشاوير)<input id="wz-daily" type="number" inputmode="decimal" min="0" step="1" value="${esc(d.daily ?? sugDaily)}" class="${inputCls} mt-1"></label>
      <label class="block text-xs text-slate-300">الحد الأسبوعي (طلعات، مشتريات أكبر)<input id="wz-weekly" type="number" inputmode="decimal" min="0" step="1" value="${esc(d.weekly ?? sugWeekly)}" class="${inputCls} mt-1"></label>
      <p class="text-[11px] text-slate-500">${income ? `الأرقام المقترحة تقريباً 15% من دخلك لليومي و10% للأسبوعي. عدّلها على راحتك.` : 'عدّلها على راحتك.'} اللي يتبقى من حد اليوم يترحّل لحاله.</p>`,
    read: f => {
      const dl = Number(f.querySelector('#wz-daily').value), wk = Number(f.querySelector('#wz-weekly').value);
      if (!(dl >= 0) || !(wk >= 0)) return 'اكتب أرقام صحيحة';
      d.daily = dl; d.weekly = wk;
    } });
  steps.push({ title: 'بطاقاتك', optional: 'cards', html: () => `
      <p class="text-xs text-slate-400">آخر 4 أرقام من كل بطاقة عشان يعرف الرسائل لمين. لو البطاقة مع أحد (عامل، سواق، قهوجي)، اكتب اسمه، ومصاريفه تطلع لحالها. تقدر تخليها فاضية.</p>
      <div id="wz-cards" class="space-y-2">${(d.cards || [{ name: '', digits: '', holder: '' }]).map(c => `<div class="grid grid-cols-[1fr_4.5rem_1fr] gap-2" data-wz-card>
        <input value="${esc(c.name)}" placeholder="اسم البطاقة" class="${inputCls}" data-wz-card-name>
        <input value="${esc(c.digits)}" inputmode="numeric" maxlength="4" placeholder="1234" class="${inputCls} ltr-input" data-wz-card-digits>
        <input value="${esc(c.holder)}" placeholder="مع مين؟ (فاضي = أنا)" class="${inputCls}" data-wz-card-holder></div>`).join('')}</div>
      <button type="button" id="wz-add-card" class="text-xs text-emerald-300">+ بطاقة ثانية</button>`,
    read: f => {
      d.cards = [...f.querySelectorAll('[data-wz-card]')].map(r => ({ name: r.querySelector('[data-wz-card-name]').value.trim(), digits: toLatinDigits(r.querySelector('[data-wz-card-digits]').value).replace(/\D/g, '').slice(-4), holder: r.querySelector('[data-wz-card-holder]').value.trim() }));
      if (d.cards.some(c => (c.name || c.holder) && c.digits.length !== 4)) return 'اكتب آخر 4 أرقام لكل بطاقة';
    } });
  steps.push({ title: 'التزاماتك الثابتة كل شهر', optional: 'obs', html: () => `
      <p class="text-xs text-slate-400">مثل الإيجار، أو القسط، أو فاتورة الجوال، أو البنزين. هذي ما تنحسب من مصروفك اليومي. تقدر تخليها فاضية وتضيفها بعدين.</p>
      <div id="wz-obs" class="space-y-2">${(d.obs || [{ name: '', amount: '', day: '' }]).map(o => `<div class="grid grid-cols-[1fr_5.5rem_3.5rem] gap-2" data-wz-ob>
        <input value="${esc(o.name)}" placeholder="الاسم (مثلاً راتب السائق)" class="${inputCls}" data-wz-ob-name><input value="${esc(o.amount)}" type="number" inputmode="decimal" min="0" step="0.01" placeholder="المبلغ" class="${inputCls}" data-wz-ob-amount><input value="${esc(o.day || '')}" type="number" inputmode="numeric" min="1" max="31" placeholder="يوم" class="${inputCls}" data-wz-ob-day></div>`).join('')}</div>
      <p class="text-[11px] text-slate-500">"يوم" اختياري: يوم الاستحقاق في الشهر، ويذكّرك قبلها بثلاث أيام.</p>
      <button type="button" id="wz-add-ob" class="text-xs text-emerald-300">+ التزام ثاني</button>`,
    read: f => { d.obs = [...f.querySelectorAll('[data-wz-ob]')].map(r => ({ name: r.querySelector('[data-wz-ob-name]').value.trim(), amount: r.querySelector('[data-wz-ob-amount]').value, day: r.querySelector('[data-wz-ob-day]').value })); } });
  steps.push({ title: 'جاهز', html: () => {
      const obs = (d.obs || []).filter(o => o.name && Number(o.amount) > 0);
      const obTotal = obs.reduce((s, o) => s + Number(o.amount), 0);
      return `<div class="surface-soft rounded-xl p-3 text-xs text-slate-200 space-y-1.5 num">
        <div>${d.mode === 'flex' ? `دخل متغير، تبدأ من ${fmt2.format(d.start || 0)} ر.س` : `${d.salary > 0 ? `راتب ${fmt2.format(d.salary)} ر.س` : 'بدون راتب محدد (الدخل من الإيداعات)'}، يبدأ الشهر يوم ${d.day}${d.shift ? ' (ينزاح عن الجمعة والسبت)' : ''}`}</div>
        ${d.mode !== 'flex' && d.carry > 0 ? `<div>+ ${fmt2.format(d.carry)} ر.س متبقي من الفترة اللي فاتت${d.salary > 0 ? `، يعني إجمالي المبالغ ${fmt2.format(d.salary + d.carry)} والدخل ${fmt2.format(d.salary)}` : ''}</div>` : ''}
        <div>${d.use === 'track' ? 'تتبع المصاريف بس، بدون حدود' : `الحد اليومي ${fmt0.format(d.daily)} · الأسبوعي ${fmt0.format(d.weekly)}`}</div>
        ${(d.cards || []).filter(c => c.digits.length === 4).length ? `<div>${(d.cards || []).filter(c => c.digits.length === 4).map(c => `${esc(c.name || 'بطاقة')} *${c.digits}${c.holder ? ` (مع ${esc(c.holder)})` : ''}`).join(' · ')}</div>` : ''}
        <div>${obs.length ? `${obs.length} التزامات ثابتة بـ ${fmt2.format(obTotal)} ر.س` : 'بدون التزامات للحين'}</div></div>
        ${HOST.available && !HOST.owner ? `<div class="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 space-y-2">
          <div class="text-xs font-bold text-white">آخر خطوة: سجّل عملياتك تلقائياً من رسائل البنك</div>
          <p class="text-[11px] text-slate-300">ضغطة وحدة تجهّز حسابك ورابطك الخاص، وبعدها تضيف الاختصار في الآيفون.</p>
          <button type="button" data-wiz-link class="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-bold">احفظ وجهّز الربط</button></div>` : ''}
        <p class="text-[11px] text-slate-400">${HOST.owner ? '' : 'وتقدر تربطها بعدين من تبويب <strong>ربط البنك</strong>. '}وكل شي تقدر تغيّره من ⚙️.</p>`;
    }, read: () => {} });
  return steps;
}
function renderWizard() {
  const steps = wizSteps(), st = steps[Math.min(wiz.step, steps.length - 1)];
  document.getElementById('wizard-step').textContent = `${wiz.step + 1} من ${steps.length}`;
  document.getElementById('wizard-bar').style.width = `${((wiz.step + 1) / steps.length) * 100}%`;
  document.getElementById('wizard-body').innerHTML = `<div class="text-sm font-bold text-emerald-200">${st.title}</div>` + st.html();
  document.getElementById('wizard-back').classList.toggle('invisible', wiz.step === 0);
  document.getElementById('wizard-next').textContent = wiz.step === steps.length - 1 ? 'ابدأ' : 'التالي';
  document.getElementById('wizard-skip-step').classList.toggle('hidden', !st.optional);
  document.getElementById('wizard-error').classList.add('hidden');
  document.getElementById('wz-add-card')?.addEventListener('click', () => {
    wizSteps()[wiz.step].read(document.getElementById('wizard-form'));
    wiz.data.cards = [...(wiz.data.cards || []), { name: '', digits: '', holder: '' }]; renderWizard();
  });
  document.getElementById('wz-add-ob')?.addEventListener('click', () => {
    wizSteps()[wiz.step].read(document.getElementById('wizard-form'));
    wiz.data.obs = [...(wiz.data.obs || []), { name: '', amount: '', day: '' }]; renderWizard();
  });
}
function openWizard() {
  wiz.step = 0;
  wiz.data = { mode: state.plan.incomeMode === 'flex' ? 'flex' : 'salary', salary: state.salary || '', day: state.plan.salaryDay || 27,
    shift: (state.plan.weekendShift || 'saudi') !== 'none' };
  document.getElementById('wizard-modal').classList.remove('hidden');
  renderWizard();
}
function finishWizard() {
  const d = wiz.data;
  state.plan.incomeMode = d.mode;
  if (d.mode === 'flex') {
    state.plan.flexStart = Math.round((Number(d.start) || 0) * 100) / 100; state.plan.flexStartDate = todayKey();
    state.plan.salaryDay = 1; state.plan.weekendShift = 'none'; state.salary = 0;
  } else {
    state.salary = Math.round((Number(d.salary) || 0) * 100) / 100; state.plan.salaryDay = d.day; state.plan.weekendShift = d.shift ? 'saudi' : 'none';
    const k = computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date()).startKey;
    state.carryovers = { ...(state.carryovers || {}), [k]: Math.round((Number(d.carry) || 0) * 100) / 100 };
  }
  state.plan.trackOnly = d.use === 'track';
  if (d.use !== 'track') { state.plan.dailyLimit = Number(d.daily); state.plan.weeklyLimit = Number(d.weekly); }
  const cards = (d.cards || []).filter(c => c.digits.length === 4);
  if (cards.length) {
    // the placeholder card of a fresh copy makes way for the real ones
    const used = new Set(state.transactions.map(t => t.cardId));
    state.cards = state.cards.filter(c => c.digits !== '0000' || used.has(c.id));
    cards.forEach((c, i) => state.cards.push({ id: 'c_' + Date.now().toString(36) + i, name: (c.name || (c.holder ? `بطاقة ${c.holder}` : 'بطاقتي')).slice(0, 40), digits: c.digits, limit: 3000, holder: c.holder ? c.holder.slice(0, 30) : null }));
  }
  const obs = (d.obs || []).filter(o => o.name && Number(o.amount) > 0);
  obs.forEach((o, i) => { const day = parseInt(toLatinDigits(o.day || ''), 10); const ob = { id: 'ob_' + Date.now().toString(36) + i, name: o.name.slice(0, 50), amount: Math.round(Number(o.amount) * 100) / 100, dueDay: day >= 1 && day <= 31 ? day : null, paid: false }; ob.type = obType(ob); state.obligations.push(ob); });
  state.onboarded = true; periodOffset = 0;
  saveState(); renderAll();
  document.getElementById('wizard-modal').classList.add('hidden');
  showToast('ميزانيتك جاهزة. الخطوة الجاية: اربط رسائل البنك');
}
document.getElementById('wizard-form').addEventListener('submit', e => {
  e.preventDefault();
  const steps = wizSteps(), err = steps[wiz.step].read(e.target);
  if (err) { const el = document.getElementById('wizard-error'); el.textContent = err; el.classList.remove('hidden'); return; }
  if (wiz.step >= wizSteps().length - 1) { finishWizard(); return; }
  wiz.step++; renderWizard();
});
document.getElementById('wizard-skip-step').addEventListener('click', () => {
  const st = wizSteps()[wiz.step]; if (!st?.optional) return;
  wiz.data[st.optional] = [];
  wiz.step++; renderWizard();
});
document.getElementById('wizard-back').addEventListener('click', () => { wizSteps()[wiz.step].read(document.getElementById('wizard-form')); wiz.step = Math.max(0, wiz.step - 1); renderWizard(); });
document.getElementById('wizard-skip').addEventListener('click', () => { document.getElementById('wizard-modal').classList.add('hidden'); state.onboarded = true; saveState(); renderAll(); });

// Tracking only: no daily or weekly limits, no surplus or pockets; the screens show what was spent.
function applyTrackOnly(m) {
  const track = !!state.plan.trackOnly, on = track || noLimit('daily');
  ['week-box', 'recovery-strip'].forEach(id => document.getElementById(id)?.classList.toggle('hidden', on || (id === 'week-box' && noLimit('weekly')) || (id === 'recovery-strip' && document.getElementById(id).classList.contains('hidden'))));
  const surplusBox = document.getElementById('surplus-balance').closest('.rounded-xl');
  surplusBox.classList.toggle('hidden', on);
  // the ring shows today's numbers now; the old bar stays hidden, and the card goes when it has nothing left in it
  document.getElementById('daily-card').classList.toggle('hidden', on && document.getElementById('week-box').classList.contains('hidden'));
  document.getElementById('kpi-savings-title').textContent = track ? 'المتبقي من الدخل' : 'الادخار المتوقع للفترة';
  document.getElementById('kpi-runway-title').textContent = track ? 'متوسط الصرف اليومي' : 'بتوصل لنهاية الفترة؟';
  document.getElementById('daily-rem-label').textContent = on ? 'ر.س صرفتها اليوم' : 'ر.س متبقية اليوم';
  if (!on) return;
  const holderCards = new Set(state.cards.filter(c => c.holder).map(c => c.id));
  const mine = t => t.kind === 'out' && t.bucket !== 'fixed' && !holderCards.has(t.cardId);
  const sum = list => list.reduce((s, t) => s + Number(t.amount || 0), 0);
  const today = todayKey();
  const wk = (() => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() - Number(state.plan.weekStart || 0) + 7) % 7)); return keyOf(d); })();
  const gen = generalTransactions(state);
  const todaySpent = sum(gen.filter(t => mine(t) && t.date === today));
  const weekSpent = sum(gen.filter(t => mine(t) && t.date >= wk && t.date <= today));
  const periodSpent = sum(m.outs.filter(mine));
  document.getElementById('daily-rem-today').textContent = fmt2.format(todaySpent);
  document.getElementById('daily-meta-today').textContent = `هذا الأسبوع: ${fmt2.format(weekSpent)} ر.س · هذه الفترة: ${fmt2.format(periodSpent)} ر.س`;
  if (!track) return;
  const left = m.totalAvailable - m.fixedTotal - m.tempTotal - periodSpent;
  const sav = document.getElementById('kpi-savings');
  if (m.totalAvailable > 0) {
    sav.innerHTML = `${left < 0 ? '-' : ''}${fmt2.format(Math.abs(left))} <span class="text-xs font-medium">ر.س</span>`;
    sav.className = `text-xl sm:text-2xl font-bold num ${left < 0 ? 'text-rose-400' : 'text-emerald-400'}`;
    document.getElementById('kpi-savings-sub').textContent = 'إجمالي المبالغ ناقص الالتزامات وناقص اللي صرفته';
  } else {
    sav.textContent = '—'; sav.className = 'text-xl sm:text-2xl font-bold num text-slate-400';
    document.getElementById('kpi-savings-sub').textContent = 'اكتب دخلك من ⚙️ لو تبي تشوف المتبقي';
  }
  const days = Math.max(1, m.w.elapsed || m.w.days);
  const run = document.getElementById('kpi-runway-status');
  run.textContent = `${fmt2.format(periodSpent / days)} ر.س`; run.className = 'text-lg sm:text-xl font-bold text-white num';
}

// ---------- Money left from the previous period ----------
const currentCycleStart = () => computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date()).startKey;
function setCarry(amount) {
  const k = currentCycleStart();
  state.carryovers = { ...(state.carryovers || {}), [k]: Math.max(0, Math.round((Number(amount) || 0) * 100) / 100) };
  saveState(); renderAll();
}
function renderCarryAsk() {
  // asked once per period, a little after a real period has started (not on a fresh copy's first day)
  const k = currentCycleStart();
  const asked = state.carryovers && k in state.carryovers;
  carryDue = !asked && (!!state.onboarded || state.salary > 0) && state.plan.incomeMode !== 'flex' && (state.transactions || []).some(t => t.date && t.date < k) ? k : null;
  document.getElementById('carry-ask').classList.add('hidden');   // asked as a notification now
}
let carryDue = null;
// What was probably left from the last period: the bank balance before this period's money moved,
// or, without a known balance, what the last period's numbers left over.
function carrySuggestions() {
  const out = [];
  const bank = bankNow();
  if (bank !== null) {
    const cur = computeMetrics(computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date()));
    const moved = cur.txs.reduce((s, t) => s + (t.kind === 'out' ? Number(t.amount) || 0 : t.kind === 'in' ? -(Number(t.amount) || 0) : 0), 0);
    out.push({ label: 'رصيدك بالبنك قبل الراتب', value: Math.max(0, Math.round(bank + moved)) });
  }
  const prev = computeMetrics(computeWindow({ ...state.plan, periodType: 'monthly' }, -1, new Date()));
  const hc = new Set(state.cards.filter(c => c.holder).map(c => c.id));
  const spent = prev.outs.filter(t => t.bucket !== 'fixed' && !hc.has(t.cardId)).reduce((s, t) => s + Number(t.amount || 0), 0);
  const left = Math.round(prev.totalAvailable - prev.fixedTotal - prev.tempTotal - spent);
  if (prev.totalAvailable > 0) out.push({ label: 'حسب أرقام الفترة اللي فاتت', value: Math.max(0, left) });
  return out;
}
document.getElementById('btn-carry-save').addEventListener('click', () => {
  const v = Number(toLatinDigits(document.getElementById('carry-input').value).replace(/,/g, ''));
  if (!(v >= 0)) { showToast('اكتب المبلغ'); return; }
  setCarry(v); showToast(`انضاف ${fmt2.format(v)} ر.س لإجمالي المبالغ`);
});
document.getElementById('btn-carry-none').addEventListener('click', () => setCarry(0));
document.getElementById('btn-carry').addEventListener('click', () => {
  const k = currentCycleStart(), cur = (state.carryovers || {})[k] || '';
  const v = ask('كم تبقى معك من الفترة اللي فاتت؟ (ينضاف لإجمالي المبالغ، والدخل يظل الراتب)', cur); if (v === null) return;
  const n = Number(toLatinDigits(v).replace(/,/g, '')); if (!(n >= 0)) { showToast('اكتب المبلغ بالأرقام'); return; }
  setCarry(n); showToast(n ? `إجمالي المبالغ صار يشمل ${fmt2.format(n)} ر.س من قبل` : 'شلت المتبقي من قبل');
});

// ---------- Sample data from older copies ----------
// Copies made before the first-use questions started with sample numbers (salary 10,000, four
// obligations, three cards, an electricity bill). Only those exact, untouched items are offered for
// removal; anything the person added or changed stays.
const LEGACY = {
  obligations: [['ob1', 'إيجار / قسط سكن', 2500], ['ob2', 'فاتورة جوال', 300], ['ob3', 'فاتورة إنترنت', 279], ['ob4', 'بنزين السيارة', 400]], // legacy-sample
  cards: [['c_daily', '1042'], ['c_shop', '8830'], ['c_salary', '4421']], // legacy-sample
  plan: { dailyLimit: 65, weeklyLimit: 300, shoppingMonthly: 350, carMonthly: 400, occasionsMonthly: 300, emergencyMonthly: 400, emergencyGoal: 15000 }, // legacy-sample
};
function legacyItems() {
  if (Number(state.salary) !== 10000) return null;
  const used = new Set(state.transactions.map(t => t.cardId));
  const obs = state.obligations.filter(o => LEGACY.obligations.some(([id, n, a]) => o.id === id && o.name === n && Number(o.amount) === a));
  if (obs.length < 3) return null; // the sample set was clearly edited: leave everything as it is
  const cards = state.cards.filter(c => LEGACY.cards.some(([id, d]) => c.id === id && c.digits === d) && !used.has(c.id));
  const goal = state.goals.find(g => g.id === 'g_elec' && g.name === 'فاتورة الكهرباء' && Number(g.target) === 1500 && !Number(g.paid)); // legacy-sample
  return { obs, cards, goal };
}
function renderLegacyAsk() {
  const box = document.getElementById('legacy-ask');
  const it = state.legacyChecked ? null : legacyItems();
  box.classList.toggle('hidden', !it);
  if (it) document.getElementById('legacy-text').textContent =
    `برنامجك بدأ بأرقام تجريبية من نسخة قديمة: راتب 10,000، و${it.obs.length} التزامات (${it.obs.map(o => o.name).join('، ')})` +
    `${it.cards.length ? `، و${it.cards.length} بطاقات تجريبية` : ''}${it.goal ? '، وفاتورة كهرباء 1,500' : ''}. نشيلها ونسألك عن أرقامك؟ عملياتك وأي شي أضفته بنفسك ما ينلمس.`;
}
document.getElementById('btn-legacy-clean').addEventListener('click', () => {
  const it = legacyItems(); if (!it) return;
  const obIds = new Set(it.obs.map(o => o.id)), cardIds = new Set(it.cards.map(c => c.id));
  state.obligations = state.obligations.filter(o => !obIds.has(o.id));
  state.cards = state.cards.filter(c => !cardIds.has(c.id));
  if (!state.cards.length) state.cards = [{ id: 'c_main', name: 'بطاقتي', digits: '0000', limit: 3000 }];
  if (it.goal) state.goals = state.goals.filter(g => g !== it.goal);
  state.salary = 0;
  // the sample limits go back to neutral ones only if they were never changed
  if (Object.entries(LEGACY.plan).every(([k, v]) => Number(state.plan[k]) === v)) {
    Object.assign(state.plan, { dailyLimit: 50, weeklyLimit: 200, shoppingMonthly: 300, carMonthly: 300, occasionsMonthly: 200, emergencyMonthly: 300, emergencyGoal: 10000 });
  }
  state.legacyChecked = true; state.onboarded = false; wizardShown = true;
  saveState(); renderAll(); showToast('شلنا البيانات التجريبية'); openWizard();
});
document.getElementById('btn-legacy-keep').addEventListener('click', () => { state.legacyChecked = true; saveState(); renderAll(); });

function mySubscriptions() {
  const held = new Set(state.cards.filter(c => c.holder).map(c => c.id));
  return detectSubscriptions(generalTransactions(state).filter(t => !held.has(t.cardId)), todayKey());
}
function renderDueSoon() {
  const tk = parseKey(todayKey());
  const subs = mySubscriptions().map(s => ({ o: { name: `اشتراك ${s.name}`, amount: s.amount }, d: Math.round((parseKey(s.next) - tk) / 864e5) })).filter(x => x.d >= 0 && x.d <= 3);
  const bn = (state.bnplPlans || []).map(p => ({ p, st: bnplStatus(p, todayKey()) })).filter(x => x.st.next).map(({ p, st }) => ({ o: { name: `قسط ${p.provider}${p.name ? ' · ' + p.name : ''}`, amount: Number(p.instalment) || 0 }, d: Math.max(0, Math.round((parseKey(st.next) - tk) / 864e5)) })).filter(x => x.d <= 3);
  const zk = state.zakat && state.zakat.start && state.zakat.goldGram ? zakat({ wealth: zakatWealth(), debtsDue: state.zakat.debts, goldGram: state.zakat.goldGram, start: state.zakat.start, today: todayKey() }) : null;
  const zks = zk && zk.reached && zk.daysLeft <= 7 ? [{ o: { name: 'الزكاة', amount: zk.due }, d: zk.daysLeft }] : [];
  const list = [...state.obligations.filter(o => !o.paid).map(o => ({ o, d: obDueIn(o) })).filter(x => x.d !== null && x.d <= 3), ...subs, ...bn, ...zks].sort((a, b) => a.d - b.d);
  const box = document.getElementById('due-soon');
  box.classList.toggle('hidden', !list.length);
  if (list.length) document.getElementById('today-card').classList.remove('hidden');
  box.innerHTML = list.length ? list.map(({ o, d }) =>
    `<div class="flex justify-between gap-2 rounded-xl bg-sky-500/10 px-3 py-2 text-xs num"><span class="text-slate-200"><span aria-hidden="true">📅</span> ${esc(o.name)}</span><span class="font-bold ${d === 0 ? 'text-amber-200' : 'text-white'}">${fmt2.format(o.amount)} ر.س · ${d === 0 ? 'اليوم' : d === 1 ? 'بكرة' : `بعد ${d} أيام`}</span></div>`).join('') : '';
}

// ---------- Spending window: any day / week / month, for the general budget or an inner one ----------
// Inner budgets (a trip, a worker...) keep their own money and transactions; the general budget leaves them out.
const sv = { scope: 'me', type: 'monthly', offset: 0, form: null, q: '' };
const liveBudgets = () => (state.budgets || []).filter(b => !b.archived);
const holderCardIds = name => state.cards.filter(c => c.holder === name).map(c => c.id);
function spendScopes() {
  const inBudget = new Set(liveBudgets().flatMap(b => b.cardIds || []));
  const holders = [...new Set(state.cards.filter(c => c.holder && !inBudget.has(c.id)).map(c => c.holder))];
  return [
    { id: 'me', label: 'ميزانيتي' },
    { id: 'all', label: 'العامة (الكل)' },
    ...liveBudgets().map(b => ({ id: b.id, label: b.name, budget: b })),
    ...holders.map(h => ({ id: 'holder:' + h, label: h })),
    ...(state.budgets || []).filter(b => b.archived && b.id === sv.scope).map(b => ({ id: b.id, label: '🗂 ' + b.name, budget: b })),
    ...((state.budgets || []).some(b => b.archived) ? [{ id: 'archive', label: '🗂 الأرشيف' }] : []),
  ];
}
function scopeTxs(scope) {
  const counted = t => t.kind === 'out' || t.kind === 'in';
  if (scope === 'all') return state.transactions.filter(counted);
  if (scope.startsWith('holder:')) { const ids = new Set(holderCardIds(scope.slice(7))); return generalTransactions(state).filter(t => counted(t) && ids.has(t.cardId)); }
  if (scope === 'me') { const held = new Set(state.cards.filter(c => c.holder).map(c => c.id)); return generalTransactions(state).filter(t => counted(t) && !held.has(t.cardId)); }
  return state.transactions.filter(t => counted(t) && budgetOfTx(t, state) === scope);
}
function spendWindow() {
  if (sv.type === 'all') return null;
  return computeWindow({ ...state.plan, periodType: sv.type }, sv.offset, new Date());
}
function openSpend(scope) {
  if (scope) { sv.scope = scope; sv.type = scope.startsWith('b_') ? 'all' : 'monthly'; sv.offset = 0; }
  sv.form = null;
  const m = document.getElementById('spend-modal'); m.classList.remove('hidden'); m.classList.add('flex');
  renderSpend();
}
function closeSpend() { const m = document.getElementById('spend-modal'); m.classList.add('hidden'); m.classList.remove('flex'); }
function renderBudgetsStrip() {
  const strip = document.getElementById('budgets-strip');
  const list = liveBudgets();
  strip.classList.toggle('hidden', !list.length);
  strip.innerHTML = list.map(b => {
    const bal = budgetBalance(state, b.id);
    return `<button type="button" data-open-budget="${esc(b.id)}" class="shrink-0 text-right surface-soft rounded-xl px-3 py-2 border border-white/5 hover:border-sky-400/40">
      <div class="text-[11px] text-slate-400">${esc(BUDGET_TYPES[b.type] || '')}${b.autoFrom && !b.autoUntil ? ' · مفتوحة' : ''}</div>
      <div class="text-xs font-bold text-white">${esc(b.name)}</div>
      <div class="text-[11px] num ${bal.left < 0 ? 'text-rose-300' : 'text-emerald-300'}">${bal.opening || bal.added ? `باقي ${fmt2.format(bal.left)}` : `صرف ${fmt2.format(bal.spent)}`} ر.س</div></button>`;
  }).join('') + (list.length ? `<button type="button" data-open-budget="new" class="shrink-0 rounded-xl px-3 py-2 border border-dashed border-white/15 text-xs text-slate-300">+ ميزانية</button>` : '');
}
document.getElementById('budgets-strip').addEventListener('click', e => {
  const b = e.target.closest('[data-open-budget]'); if (!b) return;
  if (b.dataset.openBudget === 'new') { openSpend('me'); sv.form = { mode: 'new' }; renderSpend(); } else openSpend(b.dataset.openBudget);
});
document.getElementById('btn-open-spend').addEventListener('click', () => openSpend());
document.getElementById('spend-close').addEventListener('click', closeSpend);
document.getElementById('spend-modal').addEventListener('click', e => { if (e.target.id === 'spend-modal') closeSpend(); });

function renderSpend() {
  const scopes = spendScopes();
  if (!scopes.some(s => s.id === sv.scope)) sv.scope = 'me';
  document.getElementById('spend-scopes').innerHTML = scopes.map(s => `<button type="button" data-sv-scope="${esc(s.id)}" class="shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold ${s.id === sv.scope ? 'bg-sky-500 text-slate-950' : 'bg-white/10 text-slate-200'}">${esc(s.label)}</button>`).join('')
    + `<button type="button" data-sv-new class="shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold border border-dashed border-white/20 text-slate-300">+ ميزانية جديدة</button>`;
  const body = document.getElementById('spend-body');
  if (sv.form) { body.innerHTML = budgetFormHtml(); return; }
  const scope = scopes.find(s => s.id === sv.scope);
  if (sv.scope === 'archive') { body.innerHTML = archiveHtml(); return; }
  const budget = scope.budget || null;
  const w = spendWindow();
  const qn = sv.q.trim().toLowerCase();
  const all = scopeTxs(sv.scope).filter(t => !qn || `${t.merchant || ''} ${t.merchantRaw || ''} ${catLabel(t.category)}`.toLowerCase().includes(qn));
  const txs = w ? all.filter(t => inWindow(t.date, w)) : all;
  const sm = summarize(txs);
  // the same scope one period earlier, for "more / less than before"
  const pw = w ? computeWindow({ ...state.plan, periodType: sv.type }, sv.offset - 1, new Date()) : null;
  const prev = pw ? summarize(all.filter(t => inWindow(t.date, pw))) : null;
  // a current period is compared with the same number of days of the previous one
  const prevSpent = !prev ? 0 : (w.status === 'current' && w.days > 1)
    ? all.filter(t => t.kind === 'out' && inWindow(t.date, pw) && t.date <= keyOf(addDays(pw.start, w.elapsed - 1))).reduce((s, t) => s + Number(t.amount || 0), 0)
    : prev.spent;
  const delta = (now, before) => before > 0 ? Math.round((now - before) / before * 100) : null;
  const dTotal = prev ? delta(sm.spent, prevSpent) : null;
  const types = [['daily', 'يوم'], ['weekly', 'أسبوع'], ['monthly', 'شهر'], ['all', 'الكل']];
  const label = w ? (w.type === 'monthly' ? `${w.label}` : w.label) : 'كل المدة';
  let html = `<div class="flex items-center justify-between gap-2 flex-wrap">
      <div class="flex gap-1 bg-[#0e1412] p-1 rounded-xl">${types.map(([k, l]) => `<button type="button" data-sv-type="${k}" class="px-3 py-1 rounded-lg text-xs ${sv.type === k ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-300'}">${l}</button>`).join('')}</div>
      ${w ? `<div class="flex items-center gap-1.5"><button type="button" data-sv-step="-1" class="w-8 h-8 rounded-lg bg-white/10 text-white text-base" aria-label="السابق">›</button>
        <div class="text-center min-w-[120px]"><div class="text-xs font-bold text-white num">${esc(label)}</div>${sv.offset ? `<button type="button" data-sv-today class="text-[11px] text-emerald-300">ارجع للحالية</button>` : `<div class="text-[11px] text-slate-500">الحالية</div>`}</div>
        <button type="button" data-sv-step="1" class="w-8 h-8 rounded-lg bg-white/10 text-white text-base" aria-label="التالي" ${sv.offset >= 0 ? 'disabled style="opacity:.3"' : ''}>‹</button></div>` : ''}
    </div>`;
  html += `<div class="flex gap-2"><input id="sv-q" type="search" value="${esc(sv.q)}" placeholder="ابحث: محل أو تصنيف (مثال: ستاربكس)" class="flex-1 min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2.5 py-1.5 text-xs" />
    <button type="button" data-sv-export class="shrink-0 px-2.5 py-1.5 rounded-lg bg-white/10 text-white text-[11px] font-bold">تصدير Excel</button></div>`;
  if (budget) {
    const bal = budgetBalance(state, budget.id);
    html += `<div class="rounded-xl bg-sky-500/10 border border-sky-500/30 p-3 space-y-2">
      <div class="flex items-baseline justify-between gap-2"><span class="text-xs text-slate-300">الباقي في «${esc(budget.name)}»</span><span class="text-xl font-bold num ${bal.left < 0 ? 'text-rose-300' : 'text-white'}">${fmt2.format(bal.left)} <span class="text-xs text-slate-400">ر.س</span></span></div>
      <div class="text-[11px] text-slate-400 num">بدأت بـ ${fmt2.format(bal.opening)} · دخلها ${fmt2.format(bal.added)} · صرف ${fmt2.format(bal.spent)}${budget.autoFrom && !budget.autoUntil ? ' · <span class="text-emerald-300">العمليات الجديدة تدخلها تلقائياً</span>' : ''}</div>
      ${budget.archived ? `<div class="text-[11px] text-amber-200">مغلقة ومؤرشفة في ${esc(fmtDate(new Date(budget.closedAt || Date.now())))}. ما يدخلها شي جديد.</div>` : ''}
      <div class="flex flex-wrap gap-1.5">
        <button type="button" data-sv-add="out" class="px-2.5 py-1 rounded-lg bg-rose-500/20 text-rose-100 text-[11px] font-bold">+ مصروف</button>
        <button type="button" data-sv-add="in" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-100 text-[11px] font-bold">+ إيداع</button>
        ${budget.archived ? `<button type="button" data-sv-reopen class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">إعادة فتح</button>` : `
        <button type="button" data-sv-auto class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">${budget.autoFrom && !budget.autoUntil ? 'وقّف استقبال العمليات الجديدة' : 'خلّ العمليات الجديدة تدخلها'}</button>
        <button type="button" data-sv-edit class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">تعديل</button>
        <button type="button" data-sv-close class="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-100 text-[11px] font-bold">إغلاق وأرشفة</button>`}
      </div></div>`;
  }
  html += `<div class="grid grid-cols-3 gap-2 text-center">
      <div class="surface-soft rounded-xl p-2"><div class="text-[11px] text-slate-400">الصرف</div><div class="text-sm font-bold text-white num">${fmt2.format(sm.spent)}</div>${dTotal !== null ? `<div class="text-[10px] num ${dTotal > 0 ? 'text-rose-300' : 'text-emerald-300'}">${dTotal > 0 ? '▲' : '▼'} ${Math.abs(dTotal)}% عن ${w.status === 'current' && w.days > 1 ? 'نفس الأيام من ' : ''}اللي قبلها</div>` : ''}</div>
      <div class="surface-soft rounded-xl p-2"><div class="text-[11px] text-slate-400">الإيداعات</div><div class="text-sm font-bold text-emerald-300 num">${fmt2.format(sm.income)}</div></div>
      <div class="surface-soft rounded-xl p-2"><div class="text-[11px] text-slate-400">${w && w.days > 1 ? 'متوسط اليوم' : 'العمليات'}</div><div class="text-sm font-bold text-white num">${w && w.days > 1 ? fmt2.format(sm.spent / Math.max(1, w.status === 'current' ? w.elapsed : w.days)) : sm.count}</div></div>
    </div>`;
  // spending per day: tap a day to open it
  const days = [];
  if (w && w.days > 1) for (let i = 0; i < w.days; i++) days.push(keyOf(addDays(w.start, i)));
  else if (!w) { const ks = Object.keys(sm.byDay).sort(); days.push(...ks.slice(-31)); }
  if (days.length > 1) {
    const max = Math.max(1, ...days.map(d => sm.byDay[d] || 0)), today = todayKey();
    html += `<div><div class="text-xs text-slate-400 mb-1">الصرف باليوم (اضغط يوم تشوفه)</div>
      <div class="flex items-end gap-[3px] h-24 bg-[#0e1412] rounded-xl p-2">${days.map(d => {
        const v = sm.byDay[d] || 0, h = Math.max(v ? 6 : 2, Math.round(v / max * 100));
        return `<button type="button" data-sv-day="${d}" title="${d}: ${fmt2.format(v)}" class="flex-1 rounded-t ${d === today ? 'bg-emerald-400' : v ? 'bg-sky-400/80' : 'bg-white/10'}" style="height:${h}%" aria-label="${d} ${fmt2.format(v)} ريال"></button>`;
      }).join('')}</div>
      <div class="flex justify-between text-[10px] text-slate-500 num mt-0.5"><span>${days[0].slice(5)}</span><span>${days[days.length - 1].slice(5)}</span></div></div>`;
  }
  const cats = Object.entries(sm.byCategory).sort((a, b) => b[1] - a[1]);
  if (cats.length) {
    const top = cats[0][1];
    html += `<div class="space-y-1.5"><div class="text-xs text-slate-400">حسب التصنيف</div>${cats.map(([k, v]) => `<div class="text-xs">
      <div class="flex justify-between gap-2"><span class="text-slate-200">${esc(catLabel(k))}${(() => { const d = prev && w.status !== 'current' ? delta(v, prev.byCategory[k] || 0) : null; return d === null || Math.abs(d) < 5 ? '' : ` <span class="text-[10px] ${d > 0 ? 'text-rose-300' : 'text-emerald-300'}">${d > 0 ? '▲' : '▼'}${Math.abs(d)}%</span>`; })()}</span><span class="num text-white">${fmt2.format(v)} <span class="text-slate-500">(${Math.round(v / Math.max(1, sm.spent) * 100)}%)</span></span></div>
      <div class="h-1.5 rounded-full bg-white/5 mt-0.5"><div class="h-full rounded-full bg-sky-400/80" style="width:${Math.round(v / top * 100)}%"></div></div></div>`).join('')}</div>`;
  }
  if ((sv.scope === 'me' || sv.scope === 'all') && !qn) {
    const subs = mySubscriptions();
    if (subs.length) html += `<div class="rounded-xl bg-violet-500/10 border border-violet-500/25 p-3 space-y-1.5">
      <div class="flex justify-between gap-2 text-xs"><span class="font-bold text-violet-200">اشتراكاتك المتكررة</span><span class="num text-white">${fmt2.format(monthlySubscriptionCost(subs))} ر.س / شهر</span></div>
      ${subs.map(s => `<div class="flex justify-between gap-2 text-[11px]"><span class="text-slate-200 truncate">${esc(s.name)}</span><span class="num text-slate-300 shrink-0">${fmt2.format(s.amount)} · ${s.every === 'year' ? 'سنوي' : 'شهري'} · التجديد ${esc(s.next)}</span></div>`).join('')}
      <p class="text-[10px] text-slate-500">لقيتها من عملياتك: نفس المحل ونفس المبلغ كل شهر. يذكّرك قبل التجديد بثلاث أيام.</p></div>`;
  }
  const list = txs.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 60);
  html += `<div class="space-y-1"><div class="text-xs text-slate-400">العمليات (${txs.length})</div>${list.length ? list.map(t => `<div class="flex items-center justify-between gap-2 surface-soft rounded-lg px-2.5 py-1.5 text-xs">
      <div class="min-w-0"><div class="text-white truncate">${esc(t.merchant || '')}</div><div class="text-[10px] text-slate-500 num">${esc(t.date || '')} · ${esc(t.kind === 'in' ? (INCOME_CATS[t.category] || 'إيداع') : catLabel(t.category))}${sv.scope === 'all' && budgetOfTx(t, state) ? ` · ${esc(liveBudgets().find(b => b.id === budgetOfTx(t, state))?.name || '')}` : ''}</div></div>
      <div class="flex items-center gap-1.5 shrink-0"><span class="num font-bold ${t.kind === 'in' ? 'text-emerald-300' : 'text-white'}">${t.kind === 'in' ? '+' : ''}${fmt2.format(t.amount)}</span>
        <button type="button" data-sv-edit-tx="${esc(t.id)}" class="px-1.5 py-0.5 rounded bg-white/10 text-[11px]" aria-label="تعديل">✏️</button></div></div>`).join('') : '<p class="text-xs text-slate-500 text-center py-3">ما فيه عمليات في هالفترة.</p>'}</div>`;
  if (sv.addKind) html = addFormHtml(budget) + html;
  body.innerHTML = html;
}
function archiveHtml() {
  const groups = archiveByMonth(state);
  if (!groups.length) return '<p class="text-xs text-slate-500 text-center py-4">الأرشيف فاضي.</p>';
  return `<p class="text-[11px] text-slate-400">الميزانيات اللي أغلقتها، مرتبة بشهر الإغلاق. اضغط وحدة تشوف تفاصيلها.</p>` + groups.map(([k, list]) => {
    const [y, mo] = k.split('-').map(Number);
    return `<div class="space-y-1.5"><div class="text-xs font-bold text-slate-300">${MONTHS_AR[mo - 1]} ${y}</div>${list.map(b => {
      const bal = budgetBalance(state, b.id);
      const dates = state.transactions.filter(t => budgetOfTx(t, state) === b.id && t.date).map(t => t.date).sort();
      return `<button type="button" data-sv-scope="${esc(b.id)}" class="w-full text-right surface-soft rounded-xl px-3 py-2 flex items-center justify-between gap-2">
        <span class="min-w-0"><span class="block text-xs font-bold text-white truncate">${esc(b.name)}</span><span class="block text-[10px] text-slate-500 num">${esc(BUDGET_TYPES[b.type] || '')}${dates.length ? ` · ${dates[0]} ← ${dates[dates.length - 1]}` : ''} · ${bal.count} عملية</span></span>
        <span class="text-xs num text-white shrink-0">صرف ${fmt2.format(bal.spent)}${bal.opening || bal.added ? `<span class="block text-[10px] ${bal.left < 0 ? 'text-rose-300' : 'text-emerald-300'}">باقي ${fmt2.format(bal.left)}</span>` : ''}</span></button>`;
    }).join('')}</div>`;
  }).join('');
}
function budgetFormHtml() {
  const b = sv.form.mode === 'edit' ? liveBudgets().find(x => x.id === sv.form.id) : null;
  const cards = state.cards.filter(c => c.digits && c.digits !== '0000' || c.holder);
  return `<form id="sv-budget-form" class="space-y-2.5">
    <div class="text-sm font-bold text-white">${b ? 'تعديل الميزانية' : 'ميزانية جديدة'}</div>
    <p class="text-[11px] text-slate-400">مثل: سفر، أو حساب عامل أو سائق. عملياتها تنفصل عن ميزانيتك العامة.</p>
    <input id="sv-name" required maxlength="40" placeholder="الاسم (مثال: سفر دبي، أو علي السائق)" value="${esc(b?.name || '')}" class="w-full rounded-xl border border-[#263530] bg-[#0e1412] text-white px-3 py-2 text-sm" />
    <div class="grid grid-cols-2 gap-2">
      <select id="sv-type" class="rounded-xl border border-[#263530] bg-[#0e1412] text-white px-2 py-2 text-sm">${Object.entries(BUDGET_TYPES).map(([k, v]) => `<option value="${k}" ${(b?.type || 'trip') === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <input id="sv-opening" type="number" step="0.01" min="0" inputmode="decimal" placeholder="المبلغ المبدئي (اختياري)" value="${b?.opening || ''}" class="rounded-xl border border-[#263530] bg-[#0e1412] text-white px-3 py-2 text-sm num" />
    </div>
    ${cards.length ? `<div class="text-[11px] text-slate-400">بطاقات تابعة لها (كل عملياتها تدخل هنا):</div><div class="flex flex-wrap gap-1.5">${cards.map(c => `<label class="flex items-center gap-1 text-xs text-slate-200 bg-white/5 rounded-lg px-2 py-1"><input type="checkbox" data-sv-card="${esc(c.id)}" ${(b?.cardIds || []).includes(c.id) ? 'checked' : ''} class="accent-emerald-500"> ${esc(c.holder || c.name)} *${esc(c.digits)}</label>`).join('')}</div>` : ''}
    ${b ? '' : `<label class="flex items-start gap-2 text-xs text-slate-200"><input id="sv-auto" type="checkbox" class="mt-0.5 accent-emerald-500"><span>العمليات الجديدة تدخلها تلقائياً من الحين (مفيد وقت السفر)، لين توقفها</span></label>`}
    <div class="flex gap-2 justify-between pt-1">
      ${b ? `<button type="button" data-sv-archive class="px-3 py-2 rounded-xl text-xs bg-amber-500/15 text-amber-200">إغلاق وأرشفة</button>` : '<span></span>'}
      <div class="flex gap-2"><button type="button" data-sv-cancel class="px-3 py-2 rounded-xl text-xs bg-white/10 text-white">إلغاء</button>
      <button type="submit" class="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-500 text-slate-950">حفظ</button></div>
    </div></form>`;
}
function addFormHtml(budget) {
  const isIn = sv.addKind === 'in';
  const cats = isIn ? Object.entries(INCOME_CATS) : outCategoryEntries();
  return `<form id="sv-add-form" class="rounded-xl bg-white/5 p-3 space-y-2">
    <div class="text-xs font-bold text-white">${isIn ? 'إيداع في' : 'مصروف من'} «${esc(budget?.name || '')}»</div>
    <div class="grid grid-cols-2 gap-2">
      <input id="sv-amt" type="number" step="0.01" min="0.01" required inputmode="decimal" placeholder="المبلغ" class="rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2.5 py-1.5 text-sm num" />
      <input id="sv-date" type="date" value="${todayKey()}" class="rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2.5 py-1.5 text-sm num" />
      <input id="sv-desc" maxlength="40" placeholder="${isIn ? 'الوصف (مثال: من الراتب)' : 'وين صرفت؟'}" class="rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2.5 py-1.5 text-sm" />
      <select id="sv-cat" class="rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1.5 text-sm"><option value="">التصنيف: حسب الاسم</option>${cats.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>
    </div>
    <label class="flex items-center gap-2 text-[11px] text-slate-300"><input id="sv-cash" type="checkbox" checked class="accent-emerald-500"> كاش أو خارج حساباتي (ما يأثر على رصيد البنك)</label>
    <div class="flex gap-2 justify-end"><button type="button" data-sv-add-cancel class="px-3 py-1.5 rounded-lg text-xs bg-white/10 text-white">إلغاء</button><button type="submit" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-500 text-slate-950">إضافة</button></div>
  </form>`;
}
document.getElementById('spend-modal').addEventListener('click', e => {
  const q = s => e.target.closest(s);
  let b;
  if ((b = q('[data-sv-scope]'))) { sv.scope = b.dataset.svScope; sv.type = sv.scope.startsWith('b_') ? 'all' : (sv.type === 'all' ? 'monthly' : sv.type); sv.offset = 0; sv.form = null; sv.addKind = null; renderSpend(); return; }
  if (q('[data-sv-new]')) { sv.form = { mode: 'new' }; renderSpend(); return; }
  if (q('[data-sv-export]')) { exportSpend(); return; }
  if ((b = q('[data-sv-type]'))) { sv.type = b.dataset.svType; sv.offset = 0; renderSpend(); return; }
  if ((b = q('[data-sv-step]'))) { sv.offset = Math.min(0, sv.offset + Number(b.dataset.svStep)); renderSpend(); return; }
  if (q('[data-sv-today]')) { sv.offset = 0; renderSpend(); return; }
  if ((b = q('[data-sv-day]'))) { const d = parseKey(b.dataset.svDay), t = parseKey(todayKey()); sv.type = 'daily'; sv.offset = Math.round((d - t) / 864e5); renderSpend(); return; }
  if ((b = q('[data-sv-edit-tx]'))) { openTxEditor(b.dataset.svEditTx); return; }
  if ((b = q('[data-sv-add]'))) { sv.addKind = b.dataset.svAdd; renderSpend(); document.getElementById('sv-amt')?.focus(); return; }
  if (q('[data-sv-add-cancel]')) { sv.addKind = null; renderSpend(); return; }
  if (q('[data-sv-edit]')) { sv.form = { mode: 'edit', id: sv.scope }; renderSpend(); return; }
  if (q('[data-sv-cancel]')) { sv.form = null; renderSpend(); return; }
  if (q('[data-sv-auto]')) {
    const bg = liveBudgets().find(x => x.id === sv.scope); if (!bg) return;
    if (bg.autoFrom && !bg.autoUntil) { bg.autoUntil = Date.now(); showToast('وقفت: العمليات الجديدة ترجع للميزانية العامة'); }
    else { bg.autoFrom = Date.now(); delete bg.autoUntil; liveBudgets().forEach(o => { if (o !== bg && o.autoFrom && !o.autoUntil) o.autoUntil = Date.now(); }); showToast(`العمليات الجديدة تدخل «${bg.name}» لين توقفها`); }
    saveState(); renderAll(); renderSpend(); return;
  }
  if (q('[data-sv-archive]') || q('[data-sv-close]')) {
    const bg = liveBudgets().find(x => x.id === (sv.form?.id || sv.scope)); if (!bg) return;
    if (!confirm(`إغلاق «${bg.name}» وأرشفتها؟ تنحفظ بعملياتها في الأرشيف، وما يدخلها شي جديد. وتقدر تعيد فتحها بعدين.`)) return;
    const now = Date.now();
    bg.archived = true; bg.closedAt = now; if (bg.autoFrom && !bg.autoUntil) bg.autoUntil = now;
    sv.form = null; saveState(); renderAll(); renderSpend(); showToast(`انحفظت «${bg.name}» في الأرشيف`); return;
  }
  if (q('[data-sv-reopen]')) {
    const bg = (state.budgets || []).find(x => x.id === sv.scope); if (!bg) return;
    // reopening keeps the cards' purchases from the closed time apart: they were general, so they stay general
    bg.archived = false; bg.reopenedAt = Date.now();
    (bg.cardIds || []).length && state.transactions.forEach(t => { if (bg.cardIds.includes(t.cardId) && t.budgetId === undefined && (t.createdAt || 0) > (bg.closedAt || 0) && (t.createdAt || 0) < bg.reopenedAt) { t.budgetId = ''; t.updatedAt = Date.now(); } });
    delete bg.closedAt; saveState(); renderAll(); renderSpend(); showToast(`رجعت «${bg.name}» مفتوحة`); return;
  }
});
document.getElementById('spend-modal').addEventListener('input', e => {
  if (e.target.id !== 'sv-q') return;
  sv.q = e.target.value;
  clearTimeout(sv.qTimer);
  sv.qTimer = setTimeout(() => { const pos = e.target.selectionStart; renderSpend(); const el = document.getElementById('sv-q'); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (x) {} } }, 250);
});
function exportSpend() {
  const w = spendWindow(), qn = sv.q.trim().toLowerCase();
  const scope = spendScopes().find(s => s.id === sv.scope);
  const rows = scopeTxs(sv.scope).filter(t => (!w || inWindow(t.date, w)) && (!qn || `${t.merchant || ''} ${t.merchantRaw || ''} ${catLabel(t.category)}`.toLowerCase().includes(qn)))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const cell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [['التاريخ', 'النوع', 'المبلغ', 'المحل / الوصف', 'التصنيف', 'الميزانية'].join(',')]
    .concat(rows.map(t => [t.date, t.kind === 'in' ? 'إيداع' : 'صرف', (t.kind === 'in' ? 1 : -1) * Number(t.amount || 0), t.merchant,
      t.kind === 'in' ? (INCOME_CATS[t.category] || 'إيداع') : catLabel(t.category),
      (state.budgets || []).find(b => b.id === budgetOfTx(t, state))?.name || 'العامة'].map(cell).join(',')));
  // the BOM makes Excel read the Arabic right
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const name = `مصاريف-${(scope?.label || 'ميزانيتي').replace(/[^\p{L}\p{N}]+/gu, '-')}-${w ? w.startKey + '_' + w.endKey : 'كل-المدة'}.csv`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  showToast(`صدّرت ${rows.length} عملية`);
}
document.getElementById('spend-modal').addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'sv-budget-form') {
    const name = document.getElementById('sv-name').value.trim().slice(0, 40); if (!name) return;
    const cardIds = [...document.querySelectorAll('[data-sv-card]:checked')].map(c => c.dataset.svCard);
    const fields = { name, type: document.getElementById('sv-type').value, opening: Math.max(0, parseFloat(toLatinDigits(document.getElementById('sv-opening').value)) || 0), cardIds };
    state.budgets = state.budgets || [];
    if (sv.form.mode === 'edit') Object.assign(state.budgets.find(x => x.id === sv.form.id) || {}, fields);
    else {
      const nb = { id: 'b_' + Date.now().toString(36), ...fields, createdAt: Date.now() };
      if (document.getElementById('sv-auto')?.checked) { nb.autoFrom = Date.now(); liveBudgets().forEach(o => { if (o.autoFrom && !o.autoUntil) o.autoUntil = Date.now(); }); }
      state.budgets.push(nb); sv.scope = nb.id; sv.type = 'all'; sv.offset = 0;
    }
    sv.form = null; saveState(); renderAll(); renderSpend(); showToast(`انحفظت «${name}»`); return;
  }
  if (e.target.id === 'sv-add-form') {
    const kind = sv.addKind;
    const tx = addTransaction({ kind, amount: toLatinDigits(document.getElementById('sv-amt').value), date: document.getElementById('sv-date').value,
      merchant: document.getElementById('sv-desc').value.trim() || (kind === 'in' ? 'إيداع' : 'مصروف'), category: document.getElementById('sv-cat').value,
      budgetId: sv.scope, noAccount: document.getElementById('sv-cash').checked }, { silent: true });
    if (!tx) { showToast('اكتب مبلغ صحيح'); return; }
    sv.addKind = null; renderSpend(); showToast(kind === 'in' ? 'انضاف الإيداع' : 'انضاف المصروف');
  }
});

// ---------- Luxury home: greeting, today's ring, the day by hours, latest, categories, cards ----------
let luxLeft = null, luxSp = null, luxPick = null;
const sheetState = { kind: null };
const icon = (name, cls = '') => `<i data-lucide="${name}"${cls ? ` class="${cls}"` : ''}></i>`;
const catTile = (k, sm) => { const st = catStyle(k, catLabel(k)); return `<span class="lux-icon${sm ? ' sm' : ''}" style="--c:${st.color}">${icon(st.icon)}</span>`; };
const opsWord = n => n === 1 ? 'عملية' : n === 2 ? 'عمليتين' : n <= 10 ? 'عمليات' : 'عملية';
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const dayMonth = k => { const d = parseKey(k); return `${d.getDate()} ${MONTHS_AR[d.getMonth()]}`; };
const cardName = id => { const c = state.cards.find(x => x.id === id); return c ? c.name : 'بدون بطاقة'; };
const txWhen = t => { const h = txHour(t, t.date); return h === null ? '' : clock(h); };
function txRowHtml(t, opts = {}) {
  const inc = t.kind === 'in';
  const title = inc ? (INCOME_CATS[t.category] || 'إيداع') : catLabel(t.category);
  const sub = opts.dated ? `${AR_DAYS[parseKey(t.date).getDay()]} ${dayMonth(t.date)}${txWhen(t) ? ' · ' + txWhen(t) : ''}` : [txWhen(t), t.merchant].filter(Boolean).join('، ');
  const main = opts.merchantFirst ? (t.merchant || title) : title;
  const tile = inc ? `<span class="lux-icon" style="--c:var(--lux-em)">${icon('arrow-down-left')}</span>` : catTile(t.category);
  return `<button type="button" class="lux-row" data-lux-tx="${esc(t.id)}">${opts.noIcon ? '' : tile}
    <span class="t"><b>${esc(main)}</b><small class="num">${esc(sub)}</small></span>
    <span class="v lux-num${inc ? ' in' : ''}">${inc ? '+' : ''}${fmt2.format(t.amount)}</span></button>`;
}

function renderLux(m) {
  const today = todayKey(), now = new Date();
  document.getElementById('lux-hello').textContent = greeting(now.getHours());
  // money left this period and the next payday
  const leftEl = document.getElementById('lux-left');
  leftEl.innerHTML = luxLeft === null ? '' : `الباقي من ${state.salary > 0 ? 'راتبك' : 'دخلك'} <b class="lux-num text-lg ${luxLeft < 0 ? 'lux-rose' : 'lux-gold'}">${luxLeft < 0 ? '-' : ''}${fmt0.format(Math.abs(luxLeft))}</b> ريال`;
  const pk = nextPaydayKey();
  const pd = pk ? Math.round((parseKey(pk) - parseKey(today)) / 864e5) : null;
  document.getElementById('lux-payday').innerHTML = pk ? (pd <= 0 ? `الراتب اليوم، ${dayMonth(pk)} 🎉` : `باقي <b class="num">${pd}</b> ${pd === 1 ? 'يوم' : pd <= 10 ? 'أيام' : 'يوماً'} على الراتب، ${dayMonth(pk)}`) : '';

  // the ring: today's spending by category against today's limit
  const sp = luxSp; if (!sp) return;
  const lim = sp.today.limit, spent = sp.today.spent;
  const held = new Set(state.cards.filter(c => c.holder).map(c => c.id));
  const todays = generalTransactions(state).filter(t => t.kind === 'out' && t.date === today && t.bucket === 'daily' && !held.has(t.cardId));
  const byCat = groupBy(todays, t => t.category || 'other');
  const tracking = !(lim > 0);
  const R = 104, C = 2 * Math.PI * R, denom = Math.max(lim, spent, 1), gap = byCat.length > 1 ? 4 : 0;
  let at = 0, arcs = '', knob = '';
  byCat.forEach(g => {
    const len = Math.max(0, (tracking ? g.total / Math.max(spent, 1) : g.total / denom) * C - gap);
    const col = catStyle(g.key, catLabel(g.key)).color;
    arcs += `<circle cx="120" cy="120" r="${R}" fill="none" stroke="${col}" stroke-width="14" stroke-linecap="round" stroke-dasharray="${len.toFixed(1)} ${C.toFixed(1)}" stroke-dashoffset="${(-at).toFixed(1)}" transform="rotate(-90 120 120)"/>`;
    at += len + gap;
  });
  if (at > 0) { const a = (at - gap) / C * 2 * Math.PI - Math.PI / 2; knob = `<circle cx="${(120 + R * Math.cos(a)).toFixed(1)}" cy="${(120 + R * Math.sin(a)).toFixed(1)}" r="7" fill="var(--lux-card)" stroke="${sp.today.left < 0 ? 'var(--lux-rose)' : 'var(--lux-em)'}" stroke-width="3"/>`; }
  document.getElementById('lux-ring-svg').innerHTML = `<circle cx="120" cy="120" r="${R}" fill="none" stroke="var(--lux-track)" stroke-width="14"/>
    <circle cx="120" cy="120" r="${R + 13}" fill="none" stroke="var(--lux-line)" stroke-width="1"/>${arcs}${knob}`;
  const over = !tracking && sp.today.left < 0;
  document.getElementById('lux-ring-lbl').textContent = tracking ? 'صرفت اليوم' : over ? 'تجاوزت حد اليوم بـ' : 'باقي لك اليوم';
  const big = document.getElementById('lux-ring-big');
  big.textContent = fmt0.format(tracking ? spent : Math.abs(sp.today.left));
  big.style.color = over ? 'var(--lux-rose)' : '';
  document.getElementById('lux-ring-sub').textContent = tracking ? 'بدون حد يومي، تتبّع بس' : `صرفت ${fmt0.format(spent)} من ${fmt0.format(lim)} ريال`;
  document.getElementById('lux-chips').innerHTML = (tracking ? '' : `<span>${icon('sun')}حدّ يومي <b class="num lux-ink">${fmt0.format(lim)}</b></span>`)
    + (sp.available > 0 && !tracking ? `<button type="button" data-lux-pot>${icon('piggy-bank')}الفائض يضيف لك <b class="num lux-em">+${fmt0.format(sp.available)}</b> ‹</button>` : '')
    + (byCat.length ? `<span>${byCat.slice(0, 3).map(g => `<span class="inline-flex items-center gap-1"><i class="inline-block w-2 h-2 rounded-full" style="background:${catStyle(g.key, catLabel(g.key)).color}"></i>${esc(catLabel(g.key))}</span>`).join(' ')}</span>` : '');

  // the day by hours
  const line = dayLine(generalTransactions(state).filter(t => !held.has(t.cardId)), today);
  document.getElementById('lux-day-count').textContent = line.length ? `${line.length === 2 ? '' : line.length + ' '}${opsWord(line.length)}` : 'ما فيه عمليات اليوم';
  const nowAt = (now.getHours() + now.getMinutes() / 60) / 24;
  const maxA = Math.max(1, ...line.map(x => x.amount));
  if (!line.some(x => x.id === luxPick)) luxPick = line.length ? line[line.length - 1].id : null;
  document.getElementById('lux-day-line').innerHTML = `<div class="track"></div><div class="done" style="width:${(nowAt * 100).toFixed(1)}%"></div>`
    + line.map(x => { const s = Math.round(10 + Math.sqrt(x.amount / maxA) * 14); return `<button type="button" data-lux-dot="${esc(x.id)}" class="dot${x.id === luxPick ? ' on' : ''}" style="right:${(x.at * 100).toFixed(2)}%;width:${s}px;height:${s}px;background:${catStyle(x.category, catLabel(x.category)).color}" aria-label="${esc(x.merchant)} ${fmt2.format(x.amount)}"></button>`; }).join('')
    + `<span class="now" style="right:${(nowAt * 100).toFixed(1)}%" title="الحين"></span>`;
  const pick = line.find(x => x.id === luxPick);
  document.getElementById('lux-day-tip').innerHTML = pick ? `<span class="lux-tip num">−${fmt2.format(pick.amount)} · ${clock(pick.hour)}</span>
    <div class="text-sm lux-ink mt-2 flex items-center justify-center gap-1.5">${catTile(pick.category, true)}<span>${esc(pick.merchant)} · ${esc(catLabel(pick.category))}</span></div>` : '<span class="text-xs lux-mute">أول عملية اليوم تطلع هنا على وقتها.</span>';

  // latest transactions
  const recent = generalTransactions(state).filter(t => (t.kind === 'out' || t.kind === 'in') && !held.has(t.cardId))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)).slice(0, 5);
  document.getElementById('lux-recent-card').classList.toggle('hidden', !recent.length);
  document.getElementById('lux-recent').innerHTML = recent.map(t => txRowHtml(t, { dated: t.date !== today })).join('');
  renderLuxReport();
  applyHomePrefs();
  renderCats(m);
}

// ---------- categories ----------
function catTxs(w) {
  const held = new Set(state.cards.filter(c => c.holder).map(c => c.id));
  return generalTransactions(state).filter(t => t.kind === 'out' && !held.has(t.cardId) && inWindow(t.date, w));
}
function renderCats(m) {
  const txs = catTxs(m.w), total = txs.reduce((s, t) => s + Number(t.amount || 0), 0);
  document.getElementById('cats-sub').textContent = `صرفت ${m.w.status === 'current' ? 'هالدورة' : `في ${m.w.label}`} ${fmt0.format(total)} ريال`;
  document.querySelectorAll('[data-cats-mode]').forEach(b => b.classList.toggle('on', b.dataset.catsMode === catsMode));
  document.getElementById('cats-explain').textContent = catsMode === 'cat'
    ? 'التصنيف: نوع المكان اللي دفعت فيه (مطاعم، بقالة، متاجر…)'
    : 'التوزيع: من أي ميزانية انخصم المبلغ (اليومي، الأسبوعي، الالتزامات…)';
  if (catsMode === 'bucket') { renderBuckets(txs, total); return; }
  const groups = groupBy(txs, t => t.category || 'other');
  document.getElementById('cats-grid').innerHTML = groups.length ? groups.map(g => {
    const st = catStyle(g.key, catLabel(g.key)), pct = Math.round(g.total / Math.max(1, total) * 100);
    return `<button type="button" class="lux-card lux-cat" data-lux-cat="${esc(g.key)}" style="--c:${st.color}">
      <div class="top"><span class="lux-icon" style="--c:${st.color}">${icon(st.icon)}</span><span class="pct num">${pct}%</span></div>
      <div class="name">${esc(catLabel(g.key))}</div>
      <div class="amt lux-num">${fmt0.format(g.total)}<small>ريال</small></div>
      <div class="lux-bar"><i style="width:${Math.max(3, pct)}%"></i></div>
      <div class="foot"><span>${g.count === 2 ? '' : g.count + ' '}${opsWord(g.count)}</span><span>التفاصيل ‹</span></div></button>`;
  }).join('') : '<p class="col-span-full text-center lux-mute py-10">ما فيه صرف في هالفترة.</p>';
}

// ---------- the sheet: one category, one card, more, customise home ----------
function openSheet(kind, data = {}) { Object.assign(sheetState, { kind, ...data }); document.getElementById('sheet').classList.add('open'); renderSheet(); }
function closeSheet() { sheetState.kind = null; document.getElementById('sheet').classList.remove('open'); }
function renderSheet() {
  if (!sheetState.kind) return;
  const title = document.getElementById('sheet-title'), act = document.getElementById('sheet-act'), body = document.getElementById('sheet-body');
  act.innerHTML = '';
  const fn = { cat: sheetCat, card: sheetCard, more: sheetMore, home: sheetHome, report: sheetReport, bucket: sheetBucket, loan: sheetLoan }[sheetState.kind];
  fn(title, act, body);
  if (window.lucide) lucide.createIcons();
}
const periodWindows = () => {
  const w = getWindow(), pw = getWindow(periodOffset - 1);
  // a running period is compared with the same number of days at the start of the one before
  const cut = w.status === 'current' && w.days > 1 ? keyOf(addDays(pw.start, w.elapsed - 1)) : null;
  return { w, pw, inPrev: t => inWindow(t.date, pw) && (!cut || t.date <= cut), sameTime: !!cut };
};
function sheetCat(title, act, body) {
  const k = sheetState.key, { w, pw, inPrev, sameTime } = periodWindows();
  const st = catStyle(k, catLabel(k));
  const txs = catTxs(w).filter(t => (t.category || 'other') === k);
  const prevTxs = catTxs(pw).filter(t => (t.category || 'other') === k && inPrev(t));
  const total = txs.reduce((s, t) => s + Number(t.amount || 0), 0), before = prevTxs.reduce((s, t) => s + Number(t.amount || 0), 0);
  const ch = sameTimeChange(total, before);
  title.textContent = catLabel(k);
  const shops = groupBy(txs, t => t.merchant || 'بدون اسم'), cards = groupBy(txs, t => t.cardId || '-'), bks = groupBy(txs, t => t.bucket || 'daily');
  const top = shops[0]?.total || 1;
  body.innerHTML = `<div class="lux-card p-5 space-y-3">
      <div class="flex items-center gap-3"><span class="lux-icon" style="--c:${st.color};width:52px;height:52px">${icon(st.icon)}</span>
        <div><div class="lux-num text-4xl lux-ink leading-none">${fmt0.format(total)} <span class="text-base lux-mute" style="font-family:inherit">ريال</span></div>
        <div class="text-sm lux-mute mt-1 num">${txs.length === 2 ? '' : txs.length + ' '}${opsWord(txs.length)} ${w.status === 'current' ? 'هذي الدورة' : ''}${txs.length ? ` · معدل العملية ${fmt0.format(total / txs.length)}` : ''}</div></div></div>
      ${ch !== null ? `<div class="text-sm num flex items-center gap-1.5 ${ch > 0 ? 'lux-rose' : 'lux-em'}">${icon(ch > 0 ? 'trending-up' : 'trending-down', 'w-4 h-4')}${ch > 0 ? 'أكثر' : 'أقل'} من ${sameTime ? 'نفس الوقت من ' : ''}الدورة الماضية بـ${Math.abs(ch)}٪ (كان ${fmt0.format(before)})</div>` : before === 0 && total > 0 ? '<div class="text-sm lux-mute">ما صرفت عليه في نفس الوقت من الدورة الماضية.</div>' : ''}
    </div>
    ${shops.length ? `<div class="lux-card p-5 space-y-3"><h3 class="font-bold lux-ink">وين بالضبط؟</h3>${shops.slice(0, 8).map(s => `<div class="space-y-1.5"><div class="flex justify-between gap-2 text-sm"><span class="lux-ink truncate">${esc(s.key)}</span><span class="lux-mute num shrink-0">${s.count === 1 ? 'عملية وحدة' : s.count === 2 ? 'عمليتين' : `${s.count} ${opsWord(s.count)}`}، ${fmt0.format(s.total)}</span></div><div class="lux-bar" style="--c:${st.color}"><i style="width:${Math.max(3, Math.round(s.total / top * 100))}%"></i></div></div>`).join('')}</div>` : ''}
    ${cards.length ? `<div class="lux-card p-5 space-y-2"><h3 class="font-bold lux-ink">من أي بطاقة؟</h3>${cards.map(c => `<button type="button" ${c.key !== '-' ? `data-lux-card="${esc(c.key)}"` : ''} class="w-full flex items-center justify-between gap-2 py-1.5 text-sm"><span class="flex items-center gap-2 lux-ink"><span class="lux-icon sm" style="--c:var(--lux-gold)">${icon('credit-card')}</span>${esc(c.key === '-' ? 'بدون بطاقة' : cardName(c.key))}</span><span class="num lux-mute">${c.count === 2 ? '' : c.count + ' '}${opsWord(c.count)}، ${fmt0.format(c.total)} <b class="lux-em mr-2">${Math.round(c.total / Math.max(1, total) * 100)}٪</b></span></button>`).join('')}</div>` : ''}
    ${bks.length ? `<div class="lux-card p-5 space-y-1"><h3 class="font-bold lux-ink mb-1">من أي ميزانية انخصم؟</h3>${bks.map(g => { const bs = bucketStyle(g.key); return `<button type="button" data-lux-bucket="${esc(g.key)}" class="w-full flex items-center justify-between gap-2 py-1.5 text-sm"><span class="flex items-center gap-2 lux-ink"><span class="lux-icon sm" style="--c:${bs.color}">${icon(bs.icon)}</span>${esc(bucketName(g.key))}</span><span class="num lux-mute">${opsText(g.count)}، ${fmt0.format(g.total)}</span></button>`; }).join('')}</div>` : ''}
    <div><h3 class="font-bold lux-ink mb-2 px-1">كل العمليات</h3><div class="lux-card px-4 py-1">${txs.length ? txs.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0)).map(t => txRowHtml(t, { dated: true, merchantFirst: true, noIcon: true })).join('') : '<p class="text-center lux-mute py-6 text-sm">ما فيه عمليات.</p>'}</div></div>`;
}
function cardTxs(id, w) { return state.transactions.filter(t => t.cardId === id && (t.kind === 'out' || t.kind === 'in') && (!w || inWindow(t.date, w))); }
function sheetCard(title, act, body) {
  const c = state.cards.find(x => x.id === sheetState.id); if (!c) { closeSheet(); return; }
  title.textContent = c.name;
  act.innerHTML = `<button type="button" class="lux-pill lux-em" data-lux-card-edit>${sheetState.edit ? 'رجوع' : 'تعديل'}</button>`;
  if (sheetState.edit) {
    const cr = c.credit || {};
    body.innerHTML = `<form id="lux-credit-form" class="lux-card p-5 space-y-3">
      <h3 class="font-bold lux-ink">بطاقة ائتمانية</h3><p class="text-sm lux-mute">اكتب حدّها ويوم الكشف ويوم السداد، ويحسب لك المطلوب في كل كشف والمتاح، وينبهك قبل السداد.</p>
      <label class="block text-sm lux-mute">حد البطاقة<input name="limit" type="number" min="0" step="100" inputmode="decimal" class="lux-input num mt-1" value="${esc(cr.limit || '')}" placeholder="مثلاً 10000"></label>
      <div class="grid grid-cols-2 gap-3"><label class="block text-sm lux-mute">يوم الكشف<input name="sd" type="number" min="1" max="28" inputmode="numeric" class="lux-input num mt-1" value="${esc(cr.statementDay || '')}" placeholder="مثلاً 5"></label>
      <label class="block text-sm lux-mute">يوم السداد<input name="dd" type="number" min="1" max="28" inputmode="numeric" class="lux-input num mt-1" value="${esc(cr.dueDay || '')}" placeholder="مثلاً 25"></label></div>
      <div class="flex gap-2"><button type="submit" class="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold">حفظ</button>${c.credit ? '<button type="button" data-lux-credit-off class="px-4 py-2.5 rounded-xl lux-soft lux-rose text-sm font-bold">مو ائتمانية</button>' : ''}</div></form>`;
    return;
  }
  const { w, pw } = periodWindows();
  const win = sheetState.tab === 'prev' ? pw : w;
  const txs = cardTxs(c.id, win), outs = txs.filter(t => t.kind === 'out'), ins = txs.filter(t => t.kind === 'in');
  const spent = outs.reduce((s, t) => s + Number(t.amount || 0), 0), got = ins.reduce((s, t) => s + Number(t.amount || 0), 0);
  const days = new Set(outs.map(t => t.date)).size;
  let credit = '';
  if (c.credit && Number(c.credit.limit) > 0) {
    const s = creditStatus(c, cardTxs(c.id), todayKey());
    credit = `<div class="lux-card p-5 space-y-3">
      <div class="flex items-center gap-2 lux-ink font-bold">${icon('credit-card', 'w-5 h-5 lux-gold')}ائتمانية</div>
      <div class="text-sm lux-mute">عليك للبطاقة</div><div class="lux-num text-5xl lux-ink leading-none">${fmt0.format(s.owed + s.next)} <span class="text-base lux-mute" style="font-family:inherit">ريال</span></div>
      <div class="lux-soft p-3 space-y-2 text-sm"><div class="flex justify-between"><span class="lux-mute">${icon('file-text', 'inline w-4 h-4')} مطلوب في هالكشف</span><b class="num lux-ink">${fmt2.format(s.owed)} ريال</b></div>
        <div class="lux-rule"></div><div class="flex justify-between"><span class="lux-mute">${icon('history', 'inline w-4 h-4')} بعد الكشف (للكشف الجاي)</span><b class="num lux-ink">${fmt2.format(s.next)} ريال</b></div></div>
      <div class="lux-bar" style="--c:var(--lux-em)"><i style="width:${Math.max(2, s.usedPct)}%"></i></div>
      <div class="text-sm lux-mute num">المتاح ${fmt0.format(s.available)} من حدّ ${fmt0.format(s.limit)}</div>
      <div class="lux-soft p-3 text-sm lux-ink num">${icon('calendar', 'inline w-4 h-4 lux-gold')} السداد ${dayMonth(s.dueKey)} · ${s.daysToDue <= 0 ? (s.daysToDue === 0 ? 'اليوم' : `متأخر ${-s.daysToDue} يوم`) : `بعد ${s.daysToDue} ${s.daysToDue <= 10 ? 'أيام' : 'يوماً'}`}</div>
      <div class="text-xs lux-mute">من ${dayMonth(s.closeKey)}: ${s.lastBuy ? `آخر شراء ${dayMonth(s.lastBuy)}` : 'ولا شراء'}</div>
      ${s.statement > 0 ? (s.owed > 0 ? `<button type="button" data-lux-paid="${s.closeKey}" data-amt="${s.statement}" class="w-full py-3 rounded-2xl font-bold lux-em" style="background:color-mix(in srgb,var(--lux-em) 12%,transparent)">${icon('circle-check', 'inline w-5 h-5')} سجّلت سداد ${fmt2.format(s.owed)}</button>`
        : `<div class="flex items-center justify-between text-sm"><span class="lux-em font-bold">${icon('circle-check', 'inline w-4 h-4')} كشف ${dayMonth(s.closeKey)} مسدّد</span><button type="button" data-lux-unpaid="${s.closeKey}" class="lux-mute text-xs underline">تراجع</button></div>`) : ''}
    </div>`;
  } else {
    credit = `<button type="button" data-lux-card-edit class="w-full lux-card p-4 flex items-center justify-between gap-2 text-right"><span><b class="lux-ink block">بطاقة ائتمانية؟</b><span class="text-sm lux-mute">اكتب الحد ويوم الكشف والسداد، ويحسب لك الكشف والمتاح.</span></span><span class="lux-gold">‹</span></button>`;
  }
  const cats = groupBy(outs, t => t.category || 'other');
  body.innerHTML = `<div class="lux-seg"><button type="button" data-lux-tab="this" class="${sheetState.tab !== 'prev' ? 'on' : ''}">هذي الدورة</button><button type="button" data-lux-tab="prev" class="${sheetState.tab === 'prev' ? 'on' : ''}">الدورة اللي راحت</button></div>
    <div class="lux-face space-y-4">
      <div class="flex justify-between items-start"><div><div class="text-xl font-bold">${esc(c.name)}</div><span class="chip num mt-1">••${esc(c.digits || '')}</span></div><span class="gold">${icon('credit-card', 'w-8 h-8')}</span></div>
      <div><div class="text-sm muted">صرفت منها</div><div class="lux-num text-6xl gold leading-none mt-1">${fmt0.format(spent)} <span class="text-base muted" style="font-family:inherit">ريال</span></div><div class="text-sm muted mt-1 num">${outs.length === 2 ? '' : outs.length + ' '}${opsWord(outs.length)} في ${days === 1 ? 'يوم' : days === 2 ? 'يومين' : days + ' أيام'}</div></div>
      <div class="grid grid-cols-3 text-center text-sm border-t pt-3" style="border-color:rgba(230,200,138,.2)"><div><div class="muted">نزل فيها</div><b class="num">${fmt0.format(got)}</b></div><div><div class="muted">العمليات</div><b class="num">${txs.length}</b></div><div><div class="muted">نزل − خرج</div><b class="num">${fmt0.format(got - spent)}</b></div></div>
    </div>
    ${credit}
    <div class="lux-card p-4 flex items-center gap-3"><span class="lux-icon" style="--c:var(--lux-mute)">${icon('eye')}</span><span class="flex-1"><b class="lux-ink block">ما تنحسب</b><span class="text-sm lux-mute">بطاقة الشركة أو حساب ثاني؟ خلّ عملياتها برا ميزانيتك.</span></span><button type="button" role="switch" aria-checked="${!!c.excluded}" aria-label="ما تنحسب" data-lux-exclude class="lux-switch"></button></div>
    ${cats.length ? `<div class="lux-card p-5 space-y-2"><h3 class="font-bold lux-ink">على وش صرفت منها؟</h3>${cats.map(g => `<button type="button" data-lux-cat="${esc(g.key)}" class="w-full flex items-center gap-3 py-1.5">${catTile(g.key, true)}<span class="flex-1 text-right lux-ink text-sm">${esc(catLabel(g.key))}</span><span class="num lux-mute text-sm">${fmt0.format(g.total)}</span></button>`).join('')}</div>` : ''}
    <div><h3 class="font-bold lux-ink mb-2 px-1">العمليات</h3><div class="lux-card px-4 py-1">${txs.length ? txs.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 80).map(t => txRowHtml(t, { dated: true, merchantFirst: true })).join('') : '<p class="text-center lux-mute py-6 text-sm">ما فيه عمليات في هالفترة.</p>'}</div></div>`;
}
const MORE_TABS = [['assistant', 'sparkles', 'المساعد'], ['insights', 'activity', 'الأنماط'], ['goals', 'hand-coins', 'السلف والأهداف'], ['plan', 'sliders-horizontal', 'الخطة'], ['bank', 'link', 'ربط البنك']];
function sheetMore(title, act, body) {
  title.textContent = 'المزيد';
  body.innerHTML = `<div class="lux-card px-4 py-1"><button type="button" class="lux-row" data-lux-report="month"><span class="lux-icon sm" style="--c:var(--lux-gold)">${icon('file-bar-chart')}</span><span class="t"><b>التقرير</b><small>اليوم، الأسبوع، الشهر</small></span><span class="lux-mute">‹</span></button>${MORE_TABS.map(([t, ic, l]) => `<button type="button" class="lux-row" data-lux-go="${t}"><span class="lux-icon sm" style="--c:var(--lux-gold)">${icon(ic)}</span><span class="t"><b>${l}</b></span><span class="lux-mute">‹</span></button>`).join('')}
    <button type="button" class="lux-row" data-lux-go="settings"><span class="lux-icon sm" style="--c:var(--lux-gold)">${icon('settings')}</span><span class="t"><b>الإعدادات</b></span><span class="lux-mute">‹</span></button></div>`;
}
const HOME_PARTS = [['hero', 'دائرة اليوم والباقي من الراتب'], ['day', 'يومك بالساعات'], ['report', 'تقريرك: اليوم والأسبوع والشهر'], ['recent', 'آخر العمليات'], ['today', 'اليوم بنظرة (المستحقات والتنبيهات)'], ['pots', 'الفائض اليومي والأسبوعي'], ['kpis', 'أرقام الفترة'], ['total', 'إجمالي المبالغ والمتبقي'], ['pockets', 'الجيوب ورسم توزيع الدخل']];
function applyHomePrefs() {
  const off = state.homeOff || {};
  document.querySelectorAll('#view-dashboard [data-home]').forEach(el => el.classList.toggle('home-off', !!off[el.dataset.home]));
}
function sheetHome(title, act, body) {
  title.textContent = 'خصّص رئيسيتك';
  const off = state.homeOff || {};
  body.innerHTML = `<p class="text-sm lux-mute px-1">اختر وش يطلع لك في الرئيسية. المخفي ما ينحذف، ترجّعه من هنا متى ما بغيت.</p>
    <div class="lux-card px-4 py-1">${HOME_PARTS.map(([k, l]) => `<div class="lux-row"><span class="t"><b>${l}</b></span><button type="button" role="switch" aria-checked="${!off[k]}" aria-label="${l}" data-home-toggle="${k}" class="lux-switch"></button></div>`).join('')}</div>`;
}

// wallet: net worth on top, then the cards
let luxWealth = null;
function renderWealthHero() {
  const wv = luxWealth; if (!wv) return;
  document.getElementById('w-hero-net').textContent = `${wv.net < 0 ? '-' : ''}${fmt0.format(Math.abs(wv.net))}`;
  document.getElementById('w-hero-sub').textContent = !(state.accounts || []).some(a => !a.archived) ? 'أضف حساباتك ومدخراتك تحت، وتطلع ثروتك هنا' : `ريال${wv.owed ? ` · بعد مطالبات ${fmt0.format(wv.owed)}` : ''}`;
  const parts = [['حسابات المصروف', Math.max(0, wv.bank), '#2fbf8a'], ['المدخرات', Math.max(0, wv.savings), '#d4b06a'], ['الاستثمارات', Math.max(0, wv.invest), '#5b8def']].filter(x => x[1] > 0);
  const tot = parts.reduce((s, x) => s + x[1], 0) || 1;
  document.getElementById('w-hero-bar').innerHTML = parts.map(([l, v, c]) => `<i style="flex:${v / tot};background:${c}" title="${l}"></i>`).join('');
  document.getElementById('w-hero-legend').innerHTML = parts.map(([l, v, c]) => `<span class="inline-flex items-center gap-1"><i class="inline-block w-2 h-2 rounded-full" style="background:${c}"></i>${l} ${Math.round(v / tot * 100)}٪</span>`).join('');
}
function renderWalletCards() {
  renderWealthHero();
  const box = document.getElementById('w-cards-box'), cards = state.cards.filter(c => c.digits && c.digits !== '0000');
  box.classList.toggle('hidden', !cards.length);
  const w = getWindow(), today = todayKey();
  document.getElementById('w-cards').innerHTML = cards.map(c => {
    const spent = cardTxs(c.id, w).filter(t => t.kind === 'out').reduce((s, t) => s + Number(t.amount || 0), 0);
    const cr = c.credit && Number(c.credit.limit) > 0 ? creditStatus(c, cardTxs(c.id), today) : null;
    return `<button type="button" class="lux-face text-right block w-full" data-lux-card="${esc(c.id)}">
      <div class="flex justify-between items-start"><div><div class="font-bold">${esc(c.name)}</div><span class="chip num mt-1">••${esc(c.digits)}</span></div><span class="gold">${icon(cr ? 'credit-card' : 'wallet-cards', 'w-6 h-6')}</span></div>
      <div class="flex justify-between items-end mt-4 gap-2"><div><div class="text-xs muted">صرفت منها هالدورة</div><div class="lux-num text-3xl gold leading-none">${fmt0.format(spent)}</div></div>
      ${cr ? `<div class="text-xs muted text-left num">المتاح ${fmt0.format(cr.available)}<br>${cr.owed > 0 ? `السداد ${dayMonth(cr.dueKey)}` : 'الكشف مسدّد'}</div>` : c.excluded ? '<div class="text-xs muted">ما تنحسب</div>' : c.holder ? `<div class="text-xs muted">مع ${esc(c.holder)}</div>` : ''}</div></button>`;
  }).join('');
}

// card statements due soon go in the notifications
function cardNotes(today) {
  return state.cards.filter(c => c.credit && Number(c.credit.limit) > 0).map(c => ({ c, s: creditStatus(c, cardTxs(c.id), today) }))
    .filter(({ s }) => s.owed > 0 && s.daysToDue >= 0 && s.daysToDue <= 3)
    .map(({ c, s }) => ({ key: `card:${c.id}:${s.closeKey}`, type: 'card', icon: '💳', tone: 'text-amber-200', title: `سداد ${esc(c.name)} ${daysWord(s.daysToDue)}`, body: `المطلوب ${fmt2.format(s.owed)} ر.س قبل ${dayMonth(s.dueKey)}.`, snoozeDays: 1, act: { label: 'شوف البطاقة', go: `card:${c.id}` } }));
}

// ---------- reports: today, the last 7 days, this salary month ----------
const BUCKET_ICON = { daily: 'sun', weekly: 'calendar-range', shopping: 'shopping-bag', car: 'car', occasions: 'gift', emergency: 'shield', fixed: 'file-text' };
const bucketStyle = k => ({ icon: BUCKET_ICON[k] || 'wallet', color: (BUCKET_META[k] || BUCKET_META.daily).color });
const BUCKET_SHORT = { daily: 'اليومي', weekly: 'الأسبوعي', shopping: 'المشتريات', car: 'السيارة', occasions: 'المناسبات', emergency: 'الطوارئ', fixed: 'الالتزامات' };
const bucketName = k => BUCKET_SHORT[k] || (BUCKET_META[k] || BUCKET_META.daily).label;
const REPORT_KINDS = [['day', 'اليوم'], ['week', 'الأسبوع'], ['month', 'الشهر']];
let luxPockets = {};
function reportTxs() {
  const held = new Set(state.cards.filter(c => c.holder).map(c => c.id));
  return generalTransactions(state).filter(t => !held.has(t.cardId));
}
function reportRange(kind) {
  const today = todayKey(), t = parseKey(today), k = n => keyOf(addDays(t, n));
  if (kind === 'day') return { from: today, to: today, prevFrom: k(-1), prevTo: k(-1), title: 'تقرير اليوم', vs: 'أمس' };
  if (kind === 'week') return { from: k(-6), to: today, prevFrom: k(-13), prevTo: k(-7), title: 'تقرير الأسبوع', vs: 'الأسبوع اللي قبله' };
  const now = new Date(), plan = { ...state.plan, periodType: 'monthly' };
  const from = computeWindow(plan, 0, now).startKey, pFrom = computeWindow(plan, -1, now).startKey;
  const el = Math.round((parseKey(today) - parseKey(from)) / 864e5);
  let pTo = keyOf(addDays(parseKey(pFrom), el));
  if (pTo >= from) pTo = keyOf(addDays(parseKey(from), -1));
  return { from, to: today, prevFrom: pFrom, prevTo: pTo, title: 'تقرير الشهر', vs: 'نفس الوقت من الشهر اللي قبله', month: true };
}
const reportOf = kind => { const r = reportRange(kind); return { r, p: periodReport(reportTxs(), r.from, r.to, r.prevFrom, r.prevTo) }; };
const rangeText = r => r.from === r.to ? `${AR_DAYS[parseKey(r.from).getDay()]} ${dayMonth(r.from)}` : `${dayMonth(r.from)} – ${dayMonth(r.to)}`;
const opsText = n => n === 0 ? 'ولا عملية' : n === 1 ? 'عملية وحدة' : `${n === 2 ? '' : n + ' '}${opsWord(n)}`;
function renderLuxReport() {
  document.getElementById('lux-report').innerHTML = REPORT_KINDS.map(([k, l]) => {
    const { p } = reportOf(k);
    const tone = p.change === null ? 'lux-mute' : p.change > 0 ? 'lux-rose' : 'lux-em';
    return `<button type="button" class="lux-card p-3 text-right flex flex-col gap-1.5" data-lux-report="${k}">
      <span class="text-xs lux-mute">${l}</span>
      <span class="lux-num text-2xl lux-ink leading-none">${fmt0.format(p.spent)}</span>
      <span class="text-[11px] num ${tone}">${p.change === null ? opsText(p.count) : `${p.change > 0 ? '▲' : '▼'} ${Math.abs(p.change)}٪`}</span></button>`;
  }).join('');
}
function sheetReport(title, act, body) {
  const kind = REPORT_KINDS.some(([k]) => k === sheetState.tab) ? sheetState.tab : 'week';
  const { r, p } = reportOf(kind), ls = loansSummary(state.goals || []);
  title.textContent = r.title;
  act.innerHTML = `<button type="button" class="lux-icon sm" style="--c:var(--lux-gold)" data-report-share aria-label="شارك التقرير">${icon('share-2')}</button>`;
  let extra = '';
  if (kind === 'day' && state.plan.dailyLimit > 0 && luxSp) {
    const left = luxSp.today.left;
    extra = `<div class="text-sm ${left < 0 ? 'lux-rose' : 'lux-em'}">${left < 0 ? `تجاوزت حدك اليومي بـ ${fmt0.format(-left)} ريال` : `باقي من حدك اليومي ${fmt0.format(left)} ريال`}</div>`;
  }
  if (r.month) {
    const pk = nextPaydayKey(), pd = pk ? Math.round((parseKey(pk) - parseKey(todayKey())) / 864e5) : null;
    extra = (luxLeft !== null ? `<div class="text-sm lux-ink">الباقي من ${state.salary > 0 ? 'راتبك' : 'دخلك'} <b class="lux-num text-lg ${luxLeft < 0 ? 'lux-rose' : 'lux-gold'}">${fmt0.format(luxLeft)}</b> ريال</div>` : '')
      + (pd > 0 ? `<div class="text-sm lux-mute num">باقي ${pd} ${pd === 1 ? 'يوم' : pd <= 10 ? 'أيام' : 'يوماً'} على الراتب</div>` : '');
  }
  const top = p.byCat[0]?.total || 1;
  body.innerHTML = `<div class="lux-seg">${REPORT_KINDS.map(([k, l]) => `<button type="button" data-lux-tab="${k}" class="${k === kind ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="lux-card p-5 space-y-2" id="report-main">
      <div class="text-xs lux-mute num">${rangeText(r)}</div>
      <div class="text-sm lux-mute">صرفت</div>
      <div class="lux-num text-5xl lux-ink leading-none">${fmt0.format(p.spent)} <span class="text-base lux-mute" style="font-family:inherit">ريال</span></div>
      <div class="text-sm lux-mute num">${opsText(p.count)}${p.days > 1 && p.count ? ` · معدل اليوم ${fmt0.format(p.perDay)}` : ''}</div>
      ${p.change !== null ? `<div class="text-sm num flex items-center gap-1.5 ${p.change > 0 ? 'lux-rose' : 'lux-em'}">${icon(p.change > 0 ? 'trending-up' : 'trending-down', 'w-4 h-4')}${p.change > 0 ? 'أكثر' : 'أقل'} من ${r.vs} بـ${Math.abs(p.change)}٪ (كان ${fmt0.format(p.before)})</div>` : p.spent > 0 ? `<div class="text-sm lux-mute">ما صرفت شي ${r.vs}.</div>` : ''}
      ${p.income > 0 ? `<div class="text-sm lux-em num">دخل لك ${fmt0.format(p.income)} ريال</div>` : ''}
      ${extra}
    </div>
    ${p.byCat.length ? `<div class="lux-card p-5 space-y-3"><div><h3 class="font-bold lux-ink">وين صرفت؟</h3><p class="text-xs lux-mute">حسب التصنيف: نوع المكان</p></div>
      ${p.byCat.slice(0, 6).map(g => { const st = catStyle(g.key, catLabel(g.key)); return `<div class="space-y-1.5"><div class="flex items-center justify-between gap-2 text-sm"><span class="flex items-center gap-2 lux-ink">${catTile(g.key, true)}${esc(catLabel(g.key))}</span><span class="num lux-mute">${fmt0.format(g.total)} <b class="mr-1" style="color:${st.color}">${Math.round(g.total / Math.max(1, p.spent) * 100)}٪</b></span></div><div class="lux-bar" style="--c:${st.color}"><i style="width:${Math.max(3, Math.round(g.total / top * 100))}%"></i></div></div>`; }).join('')}</div>` : ''}
    ${p.byBucket.length ? `<div class="lux-card p-5 space-y-1"><div class="mb-2"><h3 class="font-bold lux-ink">من أي ميزانية انخصم؟</h3><p class="text-xs lux-mute">حسب التوزيع: اليومي، الأسبوعي، الالتزامات…</p></div>
      ${p.byBucket.map(g => { const bs = bucketStyle(g.key); return `<div class="flex items-center justify-between gap-2 py-1 text-sm"><span class="flex items-center gap-2 lux-ink"><span class="lux-icon sm" style="--c:${bs.color}">${icon(bs.icon)}</span>${esc(bucketName(g.key))}</span><span class="num lux-mute">${opsText(g.count)}، <b class="lux-ink">${fmt0.format(g.total)}</b></span></div>`; }).join('')}</div>` : ''}
    ${p.biggest ? `<div><h3 class="font-bold lux-ink mb-2 px-1">أكبر عملية</h3><div class="lux-card px-4 py-1">${txRowHtml(p.biggest, { dated: kind !== 'day', merchantFirst: true })}</div></div>` : ''}
    ${ls.lentTotal || ls.oweTotal ? `<button type="button" data-lux-go="goals" class="lux-card p-4 w-full grid grid-cols-2 gap-3 text-right">
      <div><div class="text-xs lux-mute">لك عند الناس</div><div class="lux-num text-2xl lux-em">${fmt0.format(ls.lentTotal)}</div></div>
      <div><div class="text-xs lux-mute">عليك للناس</div><div class="lux-num text-2xl lux-rose">${fmt0.format(ls.oweTotal)}</div></div></button>` : ''}`;
}
function reportText(kind) {
  const { r, p } = reportOf(kind), ls = loansSummary(state.goals || []);
  const lines = [`${r.title} (${rangeText(r)})`, `صرفت ${fmt0.format(p.spent)} ريال في ${opsText(p.count)}`];
  if (p.change !== null) lines.push(`${p.change > 0 ? 'أكثر' : 'أقل'} من ${r.vs} بـ${Math.abs(p.change)}٪`);
  if (p.income > 0) lines.push(`دخل ${fmt0.format(p.income)} ريال`);
  if (p.byCat.length) lines.push('أكثر شي: ' + p.byCat.slice(0, 3).map(g => `${catLabel(g.key)} ${fmt0.format(g.total)}`).join('، '));
  if (ls.lentTotal || ls.oweTotal) lines.push(`السلف: لك ${fmt0.format(ls.lentTotal)}، عليك ${fmt0.format(ls.oweTotal)}`);
  return lines.join('\n');
}

// ---------- the budget a purchase came out of (daily, weekly, bills ...) ----------
let catsMode = (() => { try { return localStorage.getItem('cats_mode') === 'bucket' ? 'bucket' : 'cat'; } catch (e) { return 'cat'; } })();
function renderBuckets(txs, total) {
  const groups = groupBy(txs, t => t.bucket || 'daily');
  const keys = [...new Set([...groups.map(g => g.key), ...Object.keys(luxPockets).filter(k => luxPockets[k] > 0 && k !== 'emergency')])];
  const get = k => groups.find(g => g.key === k) || { key: k, total: 0, count: 0 };
  keys.sort((a, b) => get(b).total - get(a).total);
  document.getElementById('cats-grid').innerHTML = keys.length ? keys.map(k => {
    const g = get(k), bud = luxPockets[k] || 0, bs = bucketStyle(k);
    const pct = bud > 0 ? Math.round(g.total / bud * 100) : Math.round(g.total / Math.max(1, total) * 100);
    return `<button type="button" class="lux-card lux-cat" data-lux-bucket="${esc(k)}" style="--c:${bs.color}">
      <div class="top"><span class="lux-icon" style="--c:${bs.color}">${icon(bs.icon)}</span><span class="pct num">${pct}%</span></div>
      <div class="name">${esc(bucketName(k))}</div>
      <div class="amt lux-num">${fmt0.format(g.total)}<small>${bud > 0 ? `من ${fmt0.format(bud)}` : 'ريال'}</small></div>
      <div class="lux-bar"><i style="width:${Math.min(100, Math.max(3, pct))}%"></i></div>
      <div class="foot"><span>${opsText(g.count)}</span><span>التفاصيل ‹</span></div></button>`;
  }).join('') : '<p class="col-span-full text-center lux-mute py-10">ما فيه صرف في هالفترة.</p>';
}
function sheetBucket(title, act, body) {
  const k = sheetState.key, { w, pw, inPrev, sameTime } = periodWindows();
  const bs = bucketStyle(k);
  const txs = catTxs(w).filter(t => (t.bucket || 'daily') === k);
  const prevTxs = catTxs(pw).filter(t => (t.bucket || 'daily') === k && inPrev(t));
  const total = txs.reduce((s, t) => s + Number(t.amount || 0), 0), before = prevTxs.reduce((s, t) => s + Number(t.amount || 0), 0);
  const ch = sameTimeChange(total, before), bud = w.status === 'current' ? luxPockets[k] || 0 : 0;
  const cats = groupBy(txs, t => t.category || 'other'), top = cats[0]?.total || 1;
  title.textContent = bucketName(k);
  body.innerHTML = `<div class="lux-card p-5 space-y-3">
      <div class="flex items-center gap-3"><span class="lux-icon" style="--c:${bs.color};width:52px;height:52px">${icon(bs.icon)}</span>
        <div><div class="lux-num text-4xl lux-ink leading-none">${fmt0.format(total)} <span class="text-base lux-mute" style="font-family:inherit">ريال</span></div>
        <div class="text-sm lux-mute mt-1 num">${opsText(txs.length)}${bud > 0 ? ` · من ميزانية ${fmt0.format(bud)}` : ''}</div></div></div>
      ${bud > 0 ? `<div class="lux-bar" style="--c:${total > bud ? 'var(--lux-rose)' : bs.color}"><i style="width:${Math.min(100, Math.max(3, Math.round(total / bud * 100)))}%"></i></div>
        <div class="text-sm num ${total > bud ? 'lux-rose' : 'lux-em'}">${total > bud ? `تجاوزت بـ ${fmt0.format(total - bud)} ريال` : `باقي ${fmt0.format(bud - total)} ريال`}</div>` : ''}
      ${ch !== null ? `<div class="text-sm num flex items-center gap-1.5 ${ch > 0 ? 'lux-rose' : 'lux-em'}">${icon(ch > 0 ? 'trending-up' : 'trending-down', 'w-4 h-4')}${ch > 0 ? 'أكثر' : 'أقل'} من ${sameTime ? 'نفس الوقت من ' : ''}الدورة الماضية بـ${Math.abs(ch)}٪</div>` : ''}
    </div>
    ${cats.length ? `<div class="lux-card p-5 space-y-3"><div><h3 class="font-bold lux-ink">وش انصرف منها؟</h3><p class="text-xs lux-mute">حسب التصنيف. اضغط أي تصنيف وتشوف تفاصيله</p></div>
      ${cats.map(g => { const st = catStyle(g.key, catLabel(g.key)); return `<button type="button" data-lux-cat="${esc(g.key)}" class="w-full block space-y-1.5 text-right"><div class="flex items-center justify-between gap-2 text-sm"><span class="flex items-center gap-2 lux-ink">${catTile(g.key, true)}${esc(catLabel(g.key))}</span><span class="num lux-mute">${opsText(g.count)}، <b class="lux-ink">${fmt0.format(g.total)}</b></span></div><div class="lux-bar" style="--c:${st.color}"><i style="width:${Math.max(3, Math.round(g.total / top * 100))}%"></i></div></button>`; }).join('')}</div>` : ''}
    <div><h3 class="font-bold lux-ink mb-2 px-1">كل العمليات</h3><div class="lux-card px-4 py-1">${txs.length ? txs.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0)).map(t => txRowHtml(t, { dated: true, merchantFirst: true })).join('') : '<p class="text-center lux-mute py-6 text-sm">ما فيه عمليات.</p>'}</div></div>`;
}

// ---------- loans: what people owe you, and what you owe ----------
const loanWho = g => String(g.name || '').replace(/^دين\s+/, '').trim();
function applyLoan(g, action, amt) {
  const who = loanWho(g), r2 = n => Math.round(n * 100) / 100;
  if (action === 'borrow') {
    g.target = r2(Number(g.target) + amt);
    addTransaction({ kind: 'in', amount: amt, category: 'in_loan', merchant: `سلفة من ${who}`, goalId: g.id }, { silent: true });
    showToast(`سجلت إنك تسلّفت من ${who} ${fmt2.format(amt)}: عليك له ${fmt2.format(g.target - Number(g.paid || 0))} ر.س`);
  } else if (action === 'lend') {
    g.target = r2(Number(g.target) + amt);
    addTransaction({ kind: 'transfer', amount: amt, merchant: `سلفة لـ ${who}`, goalId: g.id, external: true }, { silent: true });
    showToast(`سجلت إنك سلّفت ${who} ${fmt2.format(amt)}: صار لك عنده ${fmt2.format(g.target - Number(g.paid || 0))} ر.س`);
  } else if (action === 'back') {
    g.paid = Math.min(Number(g.target), r2(Number(g.paid || 0) + amt));
    addTransaction({ kind: 'in', amount: amt, category: 'in_loan_back', merchant: `${who} رجّع سلفة`, goalId: g.id }, { silent: true });
    showToast(`${who} رجّع ${fmt2.format(amt)}: باقي لك ${fmt2.format(Number(g.target) - g.paid)} ر.س`);
  } else if (action === 'repay') {
    g.paid = Math.min(Number(g.target), r2(Number(g.paid || 0) + amt));
    addTransaction({ kind: 'transfer', amount: amt, merchant: `سداد ${who}`, goalId: g.id, external: true }, { silent: true });
    showToast(`سدّدت ${who} ${fmt2.format(amt)}: باقي عليك ${fmt2.format(Number(g.target) - g.paid)} ر.س`);
  }
}
function renderLoans() {
  const el = document.getElementById('loans-card');
  if (el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  const ls = loansSummary(state.goals || []);
  const row = (x, lent) => `<button type="button" class="lux-row" data-loan-open="${esc(x.g.id)}">
      <span class="lux-icon sm" style="--c:var(${lent ? '--lux-em' : '--lux-rose'})">${icon(lent ? 'arrow-up-right' : 'arrow-down-left')}</span>
      <span class="t"><b>${esc(loanWho(x.g))}</b><small class="num">${Number(x.g.paid) > 0 ? `${lent ? 'رجّع' : 'سدّدت'} ${fmt0.format(x.g.paid)} من ${fmt0.format(x.g.target)}` : `${lent ? 'سلّفته' : 'تسلّفت'} ${fmt0.format(x.g.target)}`}</small></span>
      <span class="v lux-num ${lent ? 'in' : 'out'}">${fmt0.format(x.rem)}</span></button>`;
  const people = n => `${n} ${n === 1 ? 'شخص' : n === 2 ? 'شخصين' : 'أشخاص'}`;
  el.innerHTML = `<div><h2 class="lux-title text-2xl lux-ink">السلف</h2><p class="text-xs lux-mute mt-1">فلوسك اللي عند الناس، وفلوس الناس اللي عندك</p></div>
    <div class="grid grid-cols-2 gap-3">
      <div class="lux-soft p-3"><div class="text-xs lux-mute">لك عند الناس</div><div id="loans-lent-total" class="lux-num text-3xl lux-em leading-tight">${fmt0.format(ls.lentTotal)}</div><div class="text-[11px] lux-mute">${ls.lent.length ? people(ls.lent.length) : 'ما أحد'}</div></div>
      <div class="lux-soft p-3"><div class="text-xs lux-mute">عليك للناس</div><div id="loans-owe-total" class="lux-num text-3xl lux-rose leading-tight">${fmt0.format(ls.oweTotal)}</div><div class="text-[11px] lux-mute">${ls.owe.length ? people(ls.owe.length) : 'ولا ريال'}</div></div>
    </div>
    ${ls.lent.length ? `<div><h3 class="text-sm font-bold lux-ink mb-1 px-1">لك عند الناس (سلّفتهم)</h3><div class="lux-soft px-3 py-1" id="loans-lent">${ls.lent.map(x => row(x, true)).join('')}</div></div>` : ''}
    ${ls.owe.length ? `<div><h3 class="text-sm font-bold lux-ink mb-1 px-1">عليك للناس (تسلّفت منهم)</h3><div class="lux-soft px-3 py-1" id="loans-owe">${ls.owe.map(x => row(x, false)).join('')}</div></div>` : ''}
    ${!ls.lent.length && !ls.owe.length ? '<p class="text-sm lux-mute text-center py-1">ما لك ولا عليك سلف. سجّل أول وحدة تحت.</p>' : ''}
    <form id="loan-form" class="lux-soft p-3 space-y-2">
      <div class="text-sm font-bold lux-ink">سلفة جديدة</div>
      <div class="grid grid-cols-2 gap-2"><input name="who" required maxlength="40" placeholder="مع مين؟" aria-label="اسم الشخص" class="lux-input"><input name="amt" required type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="المبلغ" aria-label="المبلغ" class="lux-input num"></div>
      <div class="grid grid-cols-2 gap-2"><button type="submit" value="lend" class="py-2.5 rounded-xl font-bold text-sm text-slate-950" style="background:var(--lux-em)">سلّفته</button><button type="submit" value="borrow" class="py-2.5 rounded-xl font-bold text-sm lux-ink" style="background:var(--lux-soft);border:1px solid var(--lux-line)">تسلّفت منه</button></div>
      <p class="text-[11px] lux-mute leading-relaxed">«سلّفته»: طلعت من حسابك وتصير لك عنده. «تسلّفت منه»: دخلت حسابك وتصير عليك. ولا وحدة تنحسب صرف أو دخل.</p>
    </form>
    ${ls.closed ? `<p class="text-[11px] lux-mute text-center">${ls.closed === 1 ? 'سلفة وحدة انتهت' : `${ls.closed} سلف انتهت`}</p>` : ''}`;
}
function sheetLoan(title, act, body) {
  const g = (state.goals || []).find(x => x.id === sheetState.id);
  if (!g) { closeSheet(); return; }
  const lent = g.type === 'lent', target = Number(g.target) || 0, paid = Number(g.paid) || 0, rem = Math.max(0, target - paid);
  title.textContent = loanWho(g);
  act.innerHTML = `<button type="button" class="lux-icon sm" style="--c:var(--lux-rose)" data-loan-del aria-label="حذف السلفة">${icon('trash-2')}</button>`;
  const hist = state.transactions.filter(t => t.goalId === g.id).sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt || 0) - (a.createdAt || 0));
  const btn = (v, l, main) => `<button type="submit" value="${v}" class="py-2.5 rounded-xl font-bold text-sm ${main ? 'text-slate-950' : 'lux-ink'}" style="${main ? `background:var(${lent ? '--lux-em' : '--lux-gold'})` : 'background:var(--lux-soft);border:1px solid var(--lux-line)'}">${l}</button>`;
  body.innerHTML = `<div class="lux-card p-5 space-y-2">
      <div class="text-sm lux-mute">${rem > 0 ? (lent ? 'باقي لك عنده' : 'باقي عليك له') : 'خلصت'}</div>
      <div class="lux-num text-5xl leading-none ${lent ? 'lux-em' : 'lux-rose'}" id="loan-rem">${fmt0.format(rem)} <span class="text-base lux-mute" style="font-family:inherit">ريال</span></div>
      <div class="text-sm lux-mute num">${lent ? 'سلّفته' : 'تسلّفت'} ${fmt0.format(target)} · ${lent ? 'رجّع' : 'سدّدت'} ${fmt0.format(paid)}</div>
      <div class="lux-bar" style="--c:var(${lent ? '--lux-em' : '--lux-gold'})"><i style="width:${Math.max(3, Math.round(paid / Math.max(1, target) * 100))}%"></i></div>
    </div>
    <form id="loan-act" class="lux-card p-4 space-y-2">
      <input name="amt" required type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="المبلغ" aria-label="المبلغ" class="lux-input num">
      <div class="grid grid-cols-2 gap-2">${lent ? btn('back', 'رجّع لي', true) + btn('lend', 'سلّفته زيادة') : btn('repay', 'سدّدت له', true) + btn('borrow', 'تسلّفت زيادة')}</div>
      ${rem > 0 ? `<button type="button" data-loan-full class="lux-link text-xs">${lent ? 'رجّع الباقي كله' : 'سدّدت الباقي كله'} (${fmt0.format(rem)})</button>` : ''}
    </form>
    ${hist.length ? `<div><h3 class="font-bold lux-ink mb-2 px-1">الحركات</h3><div class="lux-card px-4 py-1">${hist.map(t => txRowHtml(t, { dated: true, merchantFirst: true, noIcon: true })).join('')}</div></div>` : ''}`;
}
document.addEventListener('submit', e => {
  const id = e.target.id;
  if (id !== 'loan-form' && id !== 'loan-act') return;
  e.preventDefault();
  const f = new FormData(e.target), action = (e.submitter && e.submitter.value) || (id === 'loan-form' ? 'lend' : 'back');
  const amt = Math.round(parseFloat(toLatinDigits(String(f.get('amt') || ''))) * 100) / 100;
  if (!(amt > 0)) { showToast('اكتب المبلغ'); return; }
  let g;
  if (id === 'loan-form') {
    const who = String(f.get('who') || '').trim(); if (!who) { showToast('اكتب الاسم'); return; }
    const type = action === 'borrow' ? 'debt' : 'lent';
    g = state.goals.find(x => x.type === type && loanWho(x) === who && Number(x.paid || 0) < Number(x.target));
    if (!g) { g = { id: 'g_' + Date.now(), name: who, type, target: 0, paid: 0 }; state.goals.push(g); }
    e.target.reset();
  } else g = state.goals.find(x => x.id === sheetState.id);
  if (!g) return;
  applyLoan(g, action, amt);
  document.activeElement && document.activeElement.blur && document.activeElement.blur();
  saveState(); renderAll();
});

// events
document.getElementById('sheet-close').addEventListener('click', closeSheet);
document.getElementById('sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheetState.kind) closeSheet(); });
document.addEventListener('click', e => {
  const q = s => e.target.closest(s);
  let b;
  if ((b = q('[data-lux-tx]'))) { openTxEditor(b.dataset.luxTx); return; }
  if ((b = q('[data-lux-dot]'))) { luxPick = b.dataset.luxDot; renderLux(computeMetrics(getWindow())); if (window.lucide) lucide.createIcons(); return; }
  if ((b = q('[data-lux-cat]'))) { openSheet('cat', { key: b.dataset.luxCat }); return; }
  if ((b = q('[data-lux-bucket]'))) { openSheet('bucket', { key: b.dataset.luxBucket }); return; }
  if ((b = q('[data-lux-report]'))) { openSheet('report', { tab: b.dataset.luxReport }); return; }
  if ((b = q('[data-cats-mode]'))) { catsMode = b.dataset.catsMode; try { localStorage.setItem('cats_mode', catsMode); } catch (err) {} renderCats(computeMetrics(getWindow())); if (window.lucide) lucide.createIcons(); return; }
  if ((b = q('[data-loan-open]'))) { openSheet('loan', { id: b.dataset.loanOpen }); return; }
  if (q('[data-loan-full]')) { const g = state.goals.find(x => x.id === sheetState.id); if (!g) return; const rem = Math.round((Number(g.target) - Number(g.paid || 0)) * 100) / 100; if (rem > 0) { applyLoan(g, g.type === 'lent' ? 'back' : 'repay', rem); saveState(); renderAll(); } return; }
  if (q('[data-loan-del]')) { const g = state.goals.find(x => x.id === sheetState.id); if (!g || !confirm(`تحذف سلفة «${loanWho(g)}»؟ الحركات المسجّلة في حسابك تبقى.`)) return; state.goals = state.goals.filter(x => x.id !== g.id); closeSheet(); saveState(); renderAll(); showToast('انحذفت السلفة'); return; }
  if (q('[data-report-share]')) {
    const text = reportText(sheetState.tab || 'week');
    if (navigator.share) navigator.share({ text }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => showToast('نسخت التقرير'), () => showToast('ما قدرت أنسخ'));
    return;
  }
  if ((b = q('[data-lux-card]'))) { openSheet('card', { id: b.dataset.luxCard, tab: 'this', edit: false }); return; }
  if (q('[data-lux-card-edit]')) { sheetState.edit = !sheetState.edit; renderSheet(); return; }
  if ((b = q('[data-lux-tab]'))) { sheetState.tab = b.dataset.luxTab; renderSheet(); return; }
  if ((b = q('[data-lux-paid]'))) {
    const c = state.cards.find(x => x.id === sheetState.id);
    c.credit = { ...c.credit, paid: { ...(c.credit.paid || {}), [b.dataset.luxPaid]: Number(b.dataset.amt) } };
    dismiss(`card:${c.id}:${b.dataset.luxPaid}`); saveState(); renderAll(); showToast('تم: الكشف مسدّد'); return;
  }
  if ((b = q('[data-lux-unpaid]'))) { const c = state.cards.find(x => x.id === sheetState.id); const p = { ...(c.credit.paid || {}) }; delete p[b.dataset.luxUnpaid]; c.credit = { ...c.credit, paid: p }; saveState(); renderAll(); return; }
  if (q('[data-lux-credit-off]')) { const c = state.cards.find(x => x.id === sheetState.id); delete c.credit; sheetState.edit = false; saveState(); renderAll(); showToast('صارت بطاقة عادية'); return; }
  if (q('[data-lux-exclude]')) { const c = state.cards.find(x => x.id === sheetState.id); c.excluded = !c.excluded; saveState(); renderAll(); showToast(c.excluded ? 'عملياتها صارت برا ميزانيتك' : 'رجعت تنحسب في ميزانيتك'); return; }
  if ((b = q('[data-home-toggle]'))) { const k = b.dataset.homeToggle; state.homeOff = { ...(state.homeOff || {}), [k]: !(state.homeOff || {})[k] }; saveState(); applyHomePrefs(); renderSheet(); return; }
  if ((b = q('[data-lux-go]'))) { closeSheet(); if (b.dataset.luxGo === 'settings') openSettings(); else switchTab(b.dataset.luxGo); window.scrollTo({ top: 0 }); return; }
  if (q('[data-lux-pot]')) { document.getElementById('daily-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); const d = document.querySelector('#daily-card details'); if (d) d.open = true; return; }
  if ((b = q('[data-nav]'))) { if (b.dataset.nav === 'more') openSheet('more'); else { switchTab(b.dataset.nav); window.scrollTo({ top: 0 }); } }
});
document.addEventListener('submit', e => {
  if (e.target.id !== 'lux-credit-form') return;
  e.preventDefault();
  const f = new FormData(e.target), c = state.cards.find(x => x.id === sheetState.id);
  const limit = parseFloat(toLatinDigits(String(f.get('limit') || ''))), sd = parseInt(toLatinDigits(String(f.get('sd') || '')), 10), dd = parseInt(toLatinDigits(String(f.get('dd') || '')), 10);
  if (!(limit > 0) || !(sd >= 1 && sd <= 28) || !(dd >= 1 && dd <= 28)) { showToast('اكتب الحد، ويوم الكشف ويوم السداد من 1 إلى 28'); return; }
  c.credit = { since: todayKey(), ...(c.credit || {}), limit, statementDay: sd, dueDay: dd };
  sheetState.edit = false; saveState(); renderAll(); showToast('حفظت البطاقة الائتمانية');
});
document.getElementById('lux-ring').addEventListener('click', () => openSpend('me'));
document.getElementById('lux-recent-all').addEventListener('click', () => { switchTab('sms'); document.getElementById('tx-list').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
document.getElementById('btn-home-custom').addEventListener('click', () => openSheet('home'));
document.getElementById('cats-edit').addEventListener('click', () => { switchTab('plan'); document.getElementById('cats-editor').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
document.getElementById('lux-fab').addEventListener('click', () => {
  switchTab('sms');
  const f = document.getElementById('manual-tx-form');
  f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => { const i = f.querySelector('input[type="number"], input[inputmode="decimal"]'); if (i) i.focus({ preventScroll: true }); }, 350);
});
document.body.classList.add('has-luxnav');
// the period bar sits under the ring on the home tab, and at the top everywhere else
function placePeriodBar(tab) {
  const pb = document.getElementById('period-bar');
  if (tab === 'dashboard') document.getElementById('lux-hero').after(pb); else document.getElementById('period-home').after(pb);
}
placePeriodBar('dashboard');

function renderAll() {
  rollObligationsIfNewMonth();
  renderDueSoon();
  renderLegacyAsk();
  renderCarryAsk();
  renderStartBanner();
  renderBudgetsStrip();
  if (!document.getElementById('spend-modal').classList.contains('hidden')) renderSpend();
  renderPairReview();
  renderDupReview();
  applySharedShops();
  renderNoShop();
  renderCatQuestions();
  renderShareAsk();
  const w = getWindow();
  const m = computeMetrics(w);
  populateSelects();
  renderPeriodBar(w);
  renderDashboard(m);
  renderLux(m);
  renderSmart(m);
  renderInsights(m);
  renderGoals(m);
  renderDeals(m);
  applyTrackOnly(m);
  renderTransactions(m);
  renderPlan(m);
  renderImportReview();
  renderClaims();
  renderWallet();
  renderWalletCards();
  renderZakat();
  renderSeasonsFund();
  renderEditors();
  renderHostPanel();
  stackAsks();
  renderSheet();
  document.getElementById('assistant-context').textContent = `يقرأ بيانات الفترة: ${w.label} (${PERIOD_LABELS[w.type]})`;
  if (window.lucide) lucide.createIcons();
}

// ---------- Worked out on its own: balance before payday, unusual spending, Tabby/Tamara, refunds, zakat, seasons ----------
const ownOuts = () => { const held = new Set(state.cards.filter(c => c.holder).map(c => c.id)); return generalTransactions(state).filter(t => t.kind === 'out' && !held.has(t.cardId)); };
const shortDate = k => { const d = parseKey(k); return `${d.getDate()}/${d.getMonth() + 1}`; };
const daysWord = d => d === 0 ? 'اليوم' : d === 1 ? 'بكرة' : d === 2 ? 'بعد يومين' : `بعد ${d} ${d <= 10 ? 'أيام' : 'يوم'}`;
function bankNow() {
  const bal = computeBalances(state);
  const accs = (state.accounts || []).filter(a => !a.archived && (a.type === 'bank' || a.type === 'ewallet'));
  const known = accs.some(a => bal[a.id] && (bal[a.id].source === 'bank' || Number(a.opening) || bal[a.id].count));
  return known ? accs.reduce((s, a) => s + (bal[a.id]?.balance || 0), 0) : null;
}
function nextPaydayKey() {
  const t = new Date(), today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  if (!(state.salary > 0) || state.plan.incomeMode === 'flex') return keyOf(monthDate(today.getFullYear() * 12 + today.getMonth() + 1, 1));
  const day = Number(state.plan.salaryDay) || 27, shift = state.plan.weekendShift || 'saudi';
  let idx = today.getFullYear() * 12 + today.getMonth();
  if (payDate(idx, day, shift) <= today) idx += 1;
  return keyOf(payDate(idx, day, shift));
}
const bnplPlans = () => state.bnplPlans || [];
// what falls due from today: unpaid obligations, subscriptions, Tabby/Tamara instalments
function dueItems(today) {
  const items = [];
  state.obligations.filter(o => !o.paid).forEach(o => { const d = obDueIn(o); items.push({ date: d === null ? today : keyOf(addDays(parseKey(today), d)), amount: Number(o.amount) || 0, name: o.name }); });
  mySubscriptions().forEach(s => items.push({ date: s.next, amount: s.amount, name: `اشتراك ${s.name}` }));
  bnplPlans().forEach(p => { const st = bnplStatus(p, today); if (st.next) items.push({ date: st.next < today ? today : st.next, amount: Number(p.instalment) || 0, name: `قسط ${p.provider}${p.name ? ' · ' + p.name : ''}` }); });
  return items;
}
function dismissed(key) { return !!(state.dismissed || {})[key]; }
function dismiss(key) { state.dismissed = { ...(state.dismissed || {}), [key]: Date.now() }; saveState(); renderAll(); }

function settleSmart(today) {
  // later Tabby/Tamara payments go to their plan; a refund that came back closes the wait
  let changed = false;
  for (const t of bnplUnplanned(state.transactions, bnplPlans())) {
    const p = bnplMatch(bnplPlans(), t, today);
    if (p) { p.txIds = [...(p.txIds || []), t.id]; changed = true; }
  }
  const ids = [];
  for (const [outId, inId] of matchRefunds(state.transactions)) {
    const o = state.transactions.find(t => t.id === outId);
    o.refundedBy = inId; o.updatedAt = Date.now(); ids.push(outId);
    showToast(`✓ رجع لك ${fmt2.format(o.refundAmount || o.amount)} ر.س من ${o.merchant}`);
  }
  if (changed || ids.length) saveState(ids.length ? { tx: ids } : {});
}

// ---------- Notifications: alerts slide in at the top once, and stay under the bell ----------
// Each one can be snoozed for a week or hidden for good. Hidden and snoozed are synced (state);
// "already popped up" is per device (localStorage).
let lastForecast = null, notes = [];
const NOTE_TYPES = {
  carry: 'بداية كل فترة: كم باقي معك من اللي قبلها',
  due: 'التزام أو اشتراك أو قسط مستحق اليوم أو بكرة',
  short: 'رصيدك بينزل تحت الصفر قبل الراتب',
  price: 'اشتراك زاد سعره',
  cat: 'صرفت على تصنيف أكثر من عادتك',
  big: 'عملية أكبر من عادتك بكثير',
  week: 'ملخص الأسبوع (من الخميس)',
  zakat: 'موعد الزكاة قرب',
  relink: 'المتصفح مو مربوط ببياناتك',
  card: 'سداد البطاقة الائتمانية قرب',
};
const notePrefs = () => ({ popup: true, off: {}, ...(state.notePrefs || {}) });
const NOTE_SEEN = 'budget_notes_seen';
const seenNotes = () => { try { return JSON.parse(localStorage.getItem(NOTE_SEEN) || '{}'); } catch (e) { return {}; } };
function markSeen(keys) { const s = seenNotes(); keys.forEach(k => { s[k] = Date.now(); }); try { localStorage.setItem(NOTE_SEEN, JSON.stringify(s)); } catch (e) {} }
const snoozedNow = key => { const u = (state.snoozed || {})[key]; return !!u && u > todayKey(); };
function collectNotes() {
  const today = todayKey(), list = [];
  if (lastForecast && lastForecast.f.short) {
    const { f, payday } = lastForecast;
    list.push({ key: `short:${payday}`, icon: '⚠️', tone: 'text-rose-300', title: `رصيدك بينزل تحت الصفر يوم ${shortDate(f.short.date)}`,
      body: `${f.short.name !== 'الصرف اليومي' ? `لما ينخصم ${esc(f.short.name)}. ` : ''}المتوقع يوم الراتب ${money2(f.end)}. خفّف الصرف أو حوّل مبلغ قبلها.` });
  }
  priceChanges(ownOuts(), mySubscriptions(), subKey).filter(c => c.up && c.date >= keyOf(addDays(parseKey(today), -45)))
    .forEach(c => list.push({ key: `price:${c.name}:${c.date}`, icon: '💸', tone: 'text-amber-200', title: `اشتراك ${esc(c.name)} زاد سعره ${c.pct}%`, body: `من ${fmt2.format(c.from)} إلى ${fmt2.format(c.to)} ر.س. لو ما تستخدمه كثير، هذا وقت تلغيه.` }));
  unusual(ownOuts(), today).forEach(a => list.push(a.type === 'category'
    ? { key: `cat:${a.key}:${keyOf(addDays(parseKey(today), -parseKey(today).getDay()))}`, icon: '🔔', tone: 'text-amber-200', title: `${esc(catLabel(a.key))} هالأسبوع ${a.times >= 3 ? `${a.times} أضعاف` : a.times === 2 ? 'ضعف' : 'أكثر من'} عادتك`, body: `صرفت ${fmt0.format(a.amount)} ر.س، وعادتك تقريباً ${fmt0.format(a.usual)} ر.س بالأسبوع.`, act: { label: 'شوف العمليات', go: 'spend' } }
    : { key: `big:${a.tx.id}`, icon: '🔔', tone: 'text-amber-200', title: `عملية ${fmt0.format(a.amount)} ر.س عند ${esc(a.tx.merchant || '')}`, body: 'أكبر من عادتك بكثير. لو مو منك، راجع بنكك.' }));
  const dow = new Date().getDay(), ws = weekSummary(ownOuts(), today);
  if (dow >= 4 && ws.count) list.push({ key: `week:${keyOf(addDays(parseKey(today), -dow))}`, icon: '🗓️', tone: ws.change > 0 ? 'text-rose-300' : 'text-emerald-300',
    act: { label: 'التقرير كامل', go: 'report' },
    title: `ملخص أسبوعك: ${money2(ws.spent)}${ws.change !== null ? ` (${ws.change > 0 ? '▲' : '▼'}${Math.abs(ws.change)}%)` : ''}`,
    body: `${ws.count} عملية${ws.change !== null ? `، والأسبوع اللي قبله ${money2(ws.before)}` : ''}.${ws.topCategory ? ` أكثر شي: ${esc(catLabel(ws.topCategory[0]))} ${fmt0.format(ws.topCategory[1])} ر.س${ws.topShop ? `، وأكثر محل: ${esc(ws.topShop[0])}` : ''}.` : ''}` });
  if (HOST.available && HOST.claimed && !HOST.owner) list.push({ key: 'relink', icon: '🔗', tone: 'text-sky-200', title: 'هذا المتصفح مو مربوط ببياناتك',
    body: 'كل متصفح وتطبيق على الشاشة الرئيسية له ذاكرة منفصلة. اربطه بمفتاح الربط من جهازك الأول، أو برمز الاسترداد.', act: { label: 'ربط هذا المتصفح', go: 'link' } });
  // start of a period: how much was left from the last one (suggested, editable)
  if (carryDue) {
    const sug = carrySuggestions(), first = sug[0] ? sug[0].value : '';
    list.unshift({ key: `carry:${carryDue}`, type: 'carry', icon: '🎉', tone: 'text-emerald-300', sticky: true, snoozeDays: 1, noNever: true,
      title: 'بداية فترة جديدة: كم باقي معك؟',
      body: 'اللي تبقى من الفترة اللي فاتت ينضاف لإجمالي المبالغ، والدخل يظل الراتب. عدّل الرقم لو يختلف.',
      form: `<div class="flex flex-wrap items-center gap-2"><input data-carry-input type="number" inputmode="decimal" min="0" step="0.01" value="${first}" placeholder="المبلغ" aria-label="المتبقي من الفترة اللي فاتت" class="w-32 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2.5 py-1.5 text-sm num">
        <button type="button" data-carry-save class="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-bold">احفظ</button>
        <button type="button" data-carry-none class="px-3 py-1.5 rounded-lg bg-white/10 text-white text-xs">ما تبقى شي</button></div>
        ${sug.length ? `<div class="flex flex-wrap gap-1.5 text-[11px]">${sug.map(x => `<button type="button" data-carry-fill="${x.value}" class="px-2 py-0.5 rounded-lg bg-emerald-500/10 text-emerald-200 num">${x.label}: ${fmt0.format(x.value)}</button>`).join('')}</div>` : ''}` });
  }
  // due today or tomorrow
  const tk = parseKey(today);
  dueItems(today).forEach(x => {
    const d = Math.round((parseKey(x.date) - tk) / 864e5);
    if (d < 0 || d > 1) return;
    list.push({ key: `due:${x.name}:${x.date}`, type: 'due', icon: '📅', tone: 'text-sky-200', title: `${esc(x.name)} ${d === 0 ? 'اليوم' : 'بكرة'}`, body: `${fmt2.format(x.amount)} ر.س. تأكد إن الرصيد يكفي.`, snoozeDays: 1 });
  });
  // zakat within a week
  const z = state.zakat || {};
  if (z.start && z.goldGram) {
    const r = zakat({ wealth: zakatWealth(), debtsDue: z.debts, goldGram: z.goldGram, start: z.start, today });
    if (r.reached && r.daysLeft <= 7) list.push({ key: `zakat:${r.next}`, type: 'zakat', icon: '🤲', tone: 'text-emerald-300', title: `موعد الزكاة ${daysWord(r.daysLeft)}`, body: `زكاتك تقريباً ${money2(r.due)} على ${money2(r.base)}.`, act: { label: 'شوف الحساب', go: 'zakat' } });
  }
  list.push(...cardNotes(today));
  const off = notePrefs().off;
  return list.filter(n => !off[n.type || n.key.split(':')[0]] && !dismissed(n.key) && !snoozedNow(n.key));
}
const noteHtml = (n, pop) => `<div class="${pop ? '' : 'surface-soft rounded-xl p-3'} space-y-1.5" data-note="${esc(n.key)}">
    <div class="flex items-start justify-between gap-2"><div class="text-sm font-bold ${n.tone}"><span aria-hidden="true">${n.icon}</span> ${n.title}</div>
      ${pop ? `<button type="button" data-note-close class="shrink-0 text-slate-400 hover:text-white" aria-label="إغلاق">✕</button>` : ''}</div>
    <p class="text-xs text-slate-300 num">${n.body}</p>
    ${n.form || ''}
    <div class="flex flex-wrap gap-1.5 pt-0.5">
      ${n.act ? `<button type="button" data-note-go="${n.act.go}" data-key="${esc(n.key)}" class="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 text-[11px] font-bold">${n.act.label}</button>` : ''}
      <button type="button" data-note-snooze="${esc(n.key)}" data-days="${n.snoozeDays || 7}" class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">${n.snoozeDays === 1 ? 'ذكرني بكرة' : 'ذكرني بعد أسبوع'}</button>
      ${n.noNever ? '' : `<button type="button" data-note-never="${esc(n.key)}" class="px-2.5 py-1 rounded-lg text-slate-400 hover:text-white text-[11px]">لا تعرضه مجدداً</button>`}
    </div></div>`;
function renderNotes() {
  notes = collectNotes();
  const badge = document.getElementById('notes-badge');
  badge.textContent = notes.length; badge.classList.toggle('hidden', !notes.length); badge.classList.toggle('flex', !!notes.length);
  if (!document.getElementById('notes-modal').classList.contains('hidden')) fillNotesList();
  // the newest one nobody has seen on this device pops up once
  const pop = document.getElementById('note-pop');
  if (!pop.classList.contains('hidden')) { const k = pop.dataset.key; if (!notes.some(n => n.key === k) && !pop.contains(document.activeElement)) hidePop(); return; }
  const seen = seenNotes(), fresh = notes.find(n => !seen[n.key]);
  if (fresh && notePrefs().popup && document.getElementById('wizard-modal').classList.contains('hidden')) showPop(fresh);
}
let popTimer = null;
function showPop(n) {
  const pop = document.getElementById('note-pop');
  pop.dataset.key = n.key; pop.innerHTML = noteHtml(n, true);
  pop.classList.remove('hidden');
  markSeen([n.key]);
  clearTimeout(popTimer); if (!n.sticky) popTimer = setTimeout(hidePop, 12000);
}
// tapping anywhere else puts the notification away; it stays under the bell
document.addEventListener('pointerdown', e => {
  const pop = document.getElementById('note-pop');
  if (!pop.classList.contains('hidden') && !pop.contains(e.target) && !e.target.closest('#btn-notes')) hidePop();
}, true);
function hidePop() { clearTimeout(popTimer); const pop = document.getElementById('note-pop'); pop.classList.add('hidden'); pop.innerHTML = ''; delete pop.dataset.key; }
let notesView = 'list';
function fillNotesList() {
  const el = document.getElementById('notes-list');
  if (el.contains(document.activeElement) && document.activeElement.matches('input[type=number]')) return;
  document.getElementById('notes-prefs-btn').textContent = notesView === 'prefs' ? '‹ التنبيهات' : '⚙️ وش يجيني';
  if (notesView === 'prefs') {
    const p = notePrefs();
    el.innerHTML = `<p class="text-xs text-slate-400">اختر وش يجيك. اللي تطفيه ما يطلع لا فوق ولا في الجرس.</p>
      <label class="flex items-center justify-between gap-3 rounded-xl surface-soft px-3 py-2.5 text-xs text-white cursor-pointer"><span>تنزل من فوق مثل إشعار الجوال<span class="block text-[11px] text-slate-400">لو طفيته، تبقى في الجرس بس</span></span><input type="checkbox" data-note-popup ${p.popup ? 'checked' : ''} class="w-4 h-4 accent-emerald-500"></label>
      <div class="space-y-1.5">${Object.entries(NOTE_TYPES).map(([k, label]) => `<label class="flex items-center justify-between gap-3 rounded-xl surface-soft px-3 py-2.5 text-xs text-slate-200 cursor-pointer"><span>${label}</span><input type="checkbox" data-note-type="${k}" ${p.off[k] ? '' : 'checked'} class="w-4 h-4 accent-emerald-500"></label>`).join('')}</div>
      ${Object.keys(state.dismissed || {}).length || Object.keys(state.snoozed || {}).length ? `<button type="button" id="notes-reset" class="text-[11px] text-slate-400 hover:text-white underline">رجّع التنبيهات اللي أخفيتها أو أجلتها</button>` : ''}`;
    return;
  }
  el.innerHTML = notes.length ? notes.map(n => noteHtml(n, false)).join('')
    : '<p class="text-xs text-slate-400 py-6 text-center">ما فيه تنبيهات الحين ✓</p>';
}
document.addEventListener('click', e => {
  if (e.target.id !== 'notes-reset') return;
  state.dismissed = {}; state.snoozed = {}; saveState(); renderNotes(); fillNotesList(); showToast('رجعت كل التنبيهات');
});
function openNotes(view) { notesView = view === 'prefs' ? 'prefs' : 'list'; hidePop(); fillNotesList(); markSeen(notes.map(n => n.key)); const m = document.getElementById('notes-modal'); m.classList.remove('hidden'); m.classList.add('flex'); }
function closeNotes() { const m = document.getElementById('notes-modal'); m.classList.add('hidden'); m.classList.remove('flex'); }
document.getElementById('btn-notes').addEventListener('click', openNotes);
document.getElementById('notes-close').addEventListener('click', closeNotes);
document.getElementById('notes-modal').addEventListener('click', e => { if (e.target.id === 'notes-modal') closeNotes(); });
document.addEventListener('click', e => {
  const q = sel => e.target.closest(sel);
  let b;
  if (q('[data-note-close]')) { hidePop(); return; }
  if ((b = q('[data-carry-fill]'))) { const inp = b.closest('[data-note]').querySelector('[data-carry-input]'); inp.value = b.dataset.carryFill; inp.focus(); return; }
  if ((b = q('[data-carry-save]'))) {
    const v = Number(toLatinDigits(b.closest('[data-note]').querySelector('[data-carry-input]').value).replace(/,/g, ''));
    if (!(v >= 0) || b.closest('[data-note]').querySelector('[data-carry-input]').value === '') { showToast('اكتب المبلغ'); return; }
    hidePop(); setCarry(v); showToast(`انضاف ${fmt2.format(v)} ر.س لإجمالي المبالغ`); return;
  }
  if (q('[data-carry-none]')) { hidePop(); setCarry(0); showToast('تمام، بدون متبقي'); return; }
  if ((b = q('[data-note-type]'))) {
    const p = notePrefs(); p.off = { ...p.off, [b.dataset.noteType]: !b.checked }; state.notePrefs = p; saveState(); renderNotes(); return;
  }
  if ((b = q('[data-note-popup]'))) { state.notePrefs = { ...notePrefs(), popup: b.checked }; saveState(); return; }
  if (q('#notes-prefs-btn')) { notesView = notesView === 'prefs' ? 'list' : 'prefs'; fillNotesList(); return; }
  if ((b = q('[data-note-snooze]'))) {
    const days = Number(b.dataset.days) || 7;
    state.snoozed = { ...(state.snoozed || {}), [b.dataset.noteSnooze]: keyOf(addDays(parseKey(todayKey()), days)) };
    saveState(); hidePop(); renderNotes(); showToast(days === 1 ? 'أذكرك بكرة' : 'أذكرك بعد أسبوع'); return;
  }
  if ((b = q('[data-note-never]'))) {
    state.dismissed = { ...(state.dismissed || {}), [b.dataset.noteNever]: Date.now() };
    saveState(); hidePop(); renderNotes(); showToast('ما راح يطلع لك مرة ثانية'); return;
  }
  if ((b = q('[data-note-go]'))) {
    hidePop(); closeNotes();
    if (b.dataset.noteGo === 'spend') openSpend('me'); else if (b.dataset.noteGo === 'link') linkThisDevice();
    else if (b.dataset.noteGo.startsWith('card:')) { hidePop(); closeNotes(); openSheet('card', { id: b.dataset.noteGo.slice(5), tab: 'this', edit: false }); }
    else if (b.dataset.noteGo === 'report') openSheet('report', { tab: 'week' });
    else if (b.dataset.noteGo === 'zakat') { switchTab('wallet'); document.getElementById('zakat-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    return;
  }
  if (q('[data-wiz-link]')) { document.getElementById('wizard-next').click(); setTimeout(linkThisDevice, 300); }
});

// "Today at a glance": one line each, details one tap away (a <details> row)
function renderSmart(m) {
  const box = document.getElementById('smart-box');
  const today = todayKey();
  settleSmart(today);
  lastForecast = null;
  const rows = [];
  // tone: the colour of the value on the right
  const row = ({ icon, title, value = '', tone = 'text-white', body = '', note = '', open = false, dismissKey = '' }) => `
    <details class="smart-row group rounded-xl surface-soft"${open ? ' open' : ''}>
      <summary class="flex items-center justify-between gap-2 px-3 py-2 cursor-pointer list-none text-xs">
        <span class="flex items-center gap-2 min-w-0"><span aria-hidden="true">${icon}</span><span class="text-slate-200 truncate">${title}</span></span>
        <span class="flex items-center gap-2 shrink-0"><span class="font-bold num ${tone}">${value}</span>${body ? '<span class="text-slate-500 transition group-open:rotate-90" aria-hidden="true">‹</span>' : ''}${dismissKey ? `<button type="button" data-dismiss="${esc(dismissKey)}" class="text-slate-500 hover:text-white" aria-label="إخفاء">✕</button>` : ''}</span>
      </summary>
      ${note ? `<p class="px-3 -mt-1 pb-2 text-[11px] text-rose-300">${note}</p>` : ''}
      ${body ? `<div class="px-3 pb-2.5 space-y-1 text-[11px] text-slate-400">${body}</div>` : ''}
    </details>`;

  // a Tabby/Tamara payment not tied to a plan yet: asked with the other questions
  const askEl = document.getElementById('bnpl-ask');
  const ask = bnplUnplanned(state.transactions, bnplPlans()).filter(t => t.date >= keyOf(addDays(parseKey(today), -60)))[0];
  askEl.classList.toggle('hidden', !ask);
  if (ask) {
    const prov = bnplProvider(`${ask.merchant} ${ask.merchantRaw || ''}`) || 'تابي / تمارا';
    askEl.innerHTML = `<div class="text-sm font-bold text-white">دفعة ${esc(prov)} ${fmt2.format(ask.amount)} ر.س (${shortDate(ask.date)})</div>
      <p class="text-slate-300">هل هي أول قسط من شراء بالتقسيط؟ إذا قلت كم قسط، أتابع لك الباقي وموعد كل قسط.</p>
      <div class="flex flex-wrap gap-1.5"><button type="button" data-bnpl-new="${esc(ask.id)}" data-n="4" class="px-2.5 py-1 rounded-lg bg-violet-400 text-slate-950 font-bold">4 أقساط</button>
      <button type="button" data-bnpl-new="${esc(ask.id)}" data-n="3" class="px-2.5 py-1 rounded-lg bg-white/10 text-white">3 أقساط</button>
      <button type="button" data-bnpl-new="${esc(ask.id)}" data-n="6" class="px-2.5 py-1 rounded-lg bg-white/10 text-white">6 أقساط</button>
      <button type="button" data-bnpl-skip="${esc(ask.id)}" class="px-2.5 py-1 rounded-lg text-slate-400">مو تقسيط</button></div>`;
  }

  // where the balance is heading before payday
  const bank = bankNow();
  if (bank !== null && m.w.status === 'current' && !state.plan.trackOnly) {
    const payday = nextPaydayKey();
    const perDay = dailyPace(ownOuts(), today);
    const f = forecast({ balance: bank, today, payday, due: dueItems(today), perDay });
    lastForecast = { f, payday };
    const salaryWord = state.salary > 0 && state.plan.incomeMode !== 'flex' ? 'الراتب' : 'آخر الشهر';
    rows.push(row({ icon: f.short ? '⚠️' : '📈', title: `رصيدك المتوقع يوم ${salaryWord} (${shortDate(payday)})`, value: money2(f.end), tone: f.end < 0 ? 'text-rose-300' : 'text-emerald-300',
      note: f.short ? `يوم ${shortDate(f.short.date)} بينزل تحت الصفر${f.short.name !== 'الصرف اليومي' ? ` لما ينخصم ${esc(f.short.name)}` : ''}. خفّف الصرف أو حوّل مبلغ قبلها.` : '',
      body: `<p class="num">الحين ${money2(bank)}</p><p class="num">− التزامات واشتراكات وأقساط ${money2(f.dueTotal)}</p><p class="num">− صرفك المعتاد ${fmt0.format(perDay)} ر.س باليوم × ${f.days} يوم</p>` }));
  }

  // Tabby/Tamara plans still running
  const running = bnplPlans().map(p => ({ p, st: bnplStatus(p, today) })).filter(x => !x.st.done);
  if (running.length) rows.push(row({ icon: '🧾', title: `أقساط تابي وتمارا (${running.length})`, value: `باقي ${money2(running.reduce((s, x) => s + x.st.leftAmount, 0))}`, tone: running.some(x => x.st.late) ? 'text-rose-300' : 'text-white',
    body: running.map(({ p, st }) => `<div class="flex justify-between gap-2 num"><span>${esc(p.provider)}${p.name && p.name !== p.provider ? ' · ' + esc(p.name) : ''} · ${st.paid}/${st.count}</span><span class="${st.late ? 'text-rose-300' : ''}">${fmt2.format(p.instalment)} ${st.late ? 'متأخر' : daysWord(Math.round((parseKey(st.next) - parseKey(today)) / 864e5))} <button type="button" data-bnpl-del="${esc(p.id)}" class="hover:text-rose-300" aria-label="حذف الخطة">✕</button></span></div>`).join('') }));

  // refunds you are waiting for
  const waits = state.transactions.filter(t => t.kind === 'out' && t.refundWait && !t.refundedBy);
  if (waits.length) rows.push(row({ icon: '↩️', title: `مبالغ تنتظر ترجع (${waits.length})`, value: money2(waits.reduce((s, t) => s + Number(t.refundAmount || t.amount || 0), 0)), tone: 'text-sky-200',
    body: waits.map(t => `<div class="flex justify-between gap-2 num"><span>${esc(t.merchant)} · من ${Math.max(0, Math.round((parseKey(today) - parseKey(t.date)) / 864e5))} يوم</span><span>${fmt2.format(t.refundAmount || t.amount)} <button type="button" data-refund-done="${esc(t.id)}" class="text-emerald-300">رجع ✓</button></span></div>`).join('') }));

  renderNotes(m);
  box.innerHTML = rows.join('');
  box.classList.toggle('hidden', !rows.length);
  document.getElementById('today-card').classList.toggle('hidden', !rows.length && document.getElementById('due-soon').classList.contains('hidden'));
}

// Questions that wait for an answer show one at a time: "1 of 3 · next"
let askIndex = 0;
function stackAsks() {
  const wrap = document.getElementById('asks');
  const items = [...document.getElementById('asks-body').children];
  const open = items.filter(el => !el.classList.contains('hidden'));
  wrap.classList.toggle('hidden', !open.length);
  if (!open.length) return;
  if (askIndex >= open.length) askIndex = 0;
  items.forEach(el => { el.style.display = el === open[askIndex] ? '' : 'none'; });
  document.getElementById('asks-count').textContent = open.length > 1 ? `تحتاج ردك · ${askIndex + 1} من ${open.length}` : 'تحتاج ردك';
  document.getElementById('asks-next').classList.toggle('hidden', open.length < 2);
}
document.getElementById('asks-next').addEventListener('click', () => { askIndex++; stackAsks(); });
// any change inside the questions (answered, dismissed) re-stacks them
document.getElementById('asks-body').querySelectorAll(':scope > *').forEach(el => new MutationObserver(() => stackAsks()).observe(el, { attributes: true, attributeFilter: ['class'] }));

// ---------- Zakat ----------
function zakatWealth() {
  const bal = computeBalances(state);
  return (state.accounts || []).filter(a => !a.archived).reduce((s, a) => s + (bal[a.id]?.balance || 0) + (a.type === 'broker' ? (bal[a.id]?.holdingsValue || 0) : 0), 0);
}
function renderZakat() {
  const el = document.getElementById('zakat-card');
  if (el.contains(document.activeElement)) return;
  const z = state.zakat || {};
  const r = zakat({ wealth: zakatWealth(), debtsDue: z.debts, goldGram: z.goldGram, start: z.start, today: todayKey() });
  const inp = 'w-full rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2.5 py-1.5 text-xs num';
  el.innerHTML = `<div><h2 class="text-base font-bold text-white">الزكاة</h2>
      <p class="text-xs text-slate-400">ربع العشر (2.5%) من أموالك اللي حال عليها الحول إذا بلغت النصاب، وهو قيمة 85 جرام ذهب. الحساب تقريبي من أرصدة حساباتك ومحافظك، ويبقى الرجوع لأهل العلم في التفاصيل.</p></div>
    <div class="grid grid-cols-3 gap-2">
      <label class="text-[11px] text-slate-400">بداية حولك<input id="zk-start" type="date" value="${esc(z.start || '')}" class="${inp} mt-1"></label>
      <label class="text-[11px] text-slate-400">سعر جرام الذهب (24)<input id="zk-gold" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(z.goldGram || '')}" placeholder="من موقع الذهب اليوم" class="${inp} mt-1"></label>
      <label class="text-[11px] text-slate-400">ديون حالّة عليك<input id="zk-debts" type="number" min="0" step="0.01" inputmode="decimal" value="${esc(z.debts || '')}" placeholder="0" class="${inp} mt-1"></label>
    </div>
    ${!z.goldGram ? '<p class="text-[11px] text-amber-200">اكتب سعر جرام الذهب عيار 24 اليوم عشان أحسب النصاب.</p>' : `
    <div class="surface-soft rounded-xl p-3 space-y-1 text-xs num">
      <div class="flex justify-between"><span class="text-slate-400">أموالك المحسوبة</span><span class="text-white">${money2(r.base)}</span></div>
      <div class="flex justify-between"><span class="text-slate-400">النصاب (85 جرام)</span><span class="text-white">${money2(r.nisab)}</span></div>
      <div class="flex justify-between font-bold"><span class="text-slate-200">الزكاة</span><span class="${r.reached ? 'text-emerald-300' : 'text-slate-300'}">${r.reached ? money2(r.due) : 'ما بلغت النصاب'}</span></div>
      ${r.next ? `<div class="flex justify-between"><span class="text-slate-400">موعدها</span><span class="text-white">${fmtDate(parseKey(r.next))} · ${daysWord(r.daysLeft)}</span></div>` : '<p class="text-[11px] text-slate-500">حدد بداية حولك عشان أذكرك بموعدها.</p>'}
    </div>
    ${r.next && r.reached && r.daysLeft <= 30 ? '<button type="button" id="zk-paid" class="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-bold">أخرجتها، ابدأ حول جديد</button>' : ''}`}`;
}
document.addEventListener('change', e => {
  const map = { 'zk-start': 'start', 'zk-gold': 'goldGram', 'zk-debts': 'debts' };
  if (!map[e.target.id]) return;
  const v = e.target.id === 'zk-start' ? e.target.value : (parseFloat(e.target.value) || 0);
  state.zakat = { ...(state.zakat || {}), [map[e.target.id]]: v };
  saveState(); e.target.blur(); renderZakat(); renderDueSoon();
});

// ---------- Net worth, month by month ----------
function logNetWorth(net) {
  const k = todayKey().slice(0, 7);
  const log = state.netWorthLog || {};
  if (Math.abs((log[k] ?? NaN) - net) < 1) return;
  state.netWorthLog = { ...log, [k]: Math.round(net) };
  saveState();
}
function renderNetHistory() {
  const log = Object.entries(state.netWorthLog || {}).sort((a, b) => a[0].localeCompare(b[0])).slice(-12);
  const el = document.getElementById('w-net-history');
  if (log.length < 2) { el.innerHTML = '<p class="text-[11px] text-slate-500">من الشهر الجاي يطلع لك هنا رسم لثروتك شهر بشهر.</p>'; return; }
  const max = Math.max(...log.map(([, v]) => Math.abs(v)), 1);
  const first = log[0][1], last = log[log.length - 1][1];
  el.innerHTML = `<div class="flex items-end gap-1 h-16">${log.map(([k, v]) => `<div class="flex-1 flex flex-col items-center justify-end h-full" title="${k}: ${fmt0.format(v)}"><div class="w-full rounded-t ${v < 0 ? 'bg-rose-400/70' : 'bg-emerald-400/70'}" style="height:${Math.max(4, Math.abs(v) / max * 100)}%"></div></div>`).join('')}</div>
    <div class="flex gap-1 text-[9px] text-slate-500 num">${log.map(([k]) => `<span class="flex-1 text-center">${Number(k.slice(5))}</span>`).join('')}</div>
    <p class="text-[11px] num ${last >= first ? 'text-emerald-300' : 'text-rose-300'}">${last >= first ? '▲' : '▼'} ${money2(Math.abs(last - first))} من ${MONTHS_AR[Number(log[0][0].slice(5)) - 1]}</p>`;
}

// ---------- Seasons to put money aside for ----------
function seasonsState() { return state.seasons || SEASON_DEFAULTS.map(s => ({ ...s })); }
function renderSeasonsFund() {
  const el = document.getElementById('seasons-fund');
  if (el.contains(document.activeElement)) return;
  const list = seasonPlan(seasonsState(), todayKey());
  const off = seasonsState().filter(s => s.off);
  const total = list.reduce((s, x) => s + x.perMonth, 0);
  const inp = 'w-20 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1 text-xs num';
  el.innerHTML = `<div class="flex items-start justify-between gap-2"><div><h2 class="text-base font-bold text-white">مواسم تحتاج لها فلوس</h2>
      <p class="text-xs text-slate-400">رمضان والعيد والمدارس والسفر: كم تحط كل شهر عشان الموسم يجي وفلوسه جاهزة. تواريخ رمضان والعيدين من تقويم أم القرى.</p></div>
      <div class="text-left shrink-0"><div class="text-[11px] text-slate-400">بالشهر</div><div class="text-base font-bold text-emerald-300 num">${fmt0.format(total)} ر.س</div></div></div>
    <div class="space-y-2">${list.map(s => `<div class="surface-soft rounded-xl p-2.5 space-y-1.5">
      <div class="flex justify-between gap-2 text-xs"><span class="font-bold text-white">${esc(s.name)}</span><span class="text-slate-400 num">${fmtDate(parseKey(s.date))} · ${daysWord(s.days)}</span></div>
      <div class="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
        <label>يحتاج <input data-season="${esc(s.id)}" data-f="target" type="number" min="0" inputmode="decimal" value="${esc(s.target || 0)}" class="${inp}"></label>
        <label>جمعت <input data-season="${esc(s.id)}" data-f="saved" type="number" min="0" inputmode="decimal" value="${esc(s.saved || 0)}" class="${inp}"></label>
        <span class="text-emerald-300 font-bold num">${s.need > 0 ? `حط ${fmt0.format(s.perMonth)} ر.س كل شهر` : 'جاهز ✓'}</span>
        <button type="button" data-season-off="${esc(s.id)}" class="mr-auto text-slate-500 hover:text-rose-300">ما أحتاجه</button>
      </div></div>`).join('')}</div>
    ${off.length ? `<div class="flex flex-wrap gap-1.5 text-[11px]">${off.map(s => `<button type="button" data-season-on="${esc(s.id)}" class="px-2 py-0.5 rounded-lg bg-white/5 text-slate-400">+ ${esc(s.name)}</button>`).join('')}</div>` : ''}`;
}
function setSeason(id, patch) {
  state.seasons = seasonsState().map(s => s.id === id ? { ...s, ...patch } : s);
  saveState();
}
document.addEventListener('change', e => {
  const id = e.target.dataset && e.target.dataset.season;
  if (!id) return;
  setSeason(id, { [e.target.dataset.f]: parseFloat(e.target.value) || 0 });
  e.target.blur(); renderSeasonsFund();
});

document.addEventListener('click', e => {
  const q = s => e.target.closest(s);
  let b;
  if ((b = q('[data-dismiss]'))) return dismiss(b.dataset.dismiss);
  if ((b = q('[data-bnpl-new]'))) {
    const t = state.transactions.find(x => x.id === b.dataset.bnplNew); if (!t) return;
    const prov = bnplProvider(`${t.merchant} ${t.merchantRaw || ''}`) || 'تابي';
    state.bnplPlans = [...bnplPlans(), { id: 'bn_' + Date.now().toString(36), provider: prov, name: t.merchant && !BNPL_RE.test(t.merchant) ? t.merchant : '', instalment: t.amount, count: Number(b.dataset.n), start: t.date, txIds: [t.id] }];
    saveState(); renderAll(); showToast(`تمام، باقي ${Number(b.dataset.n) - 1} أقساط بـ ${fmt2.format(t.amount * (Number(b.dataset.n) - 1))} ر.س`);
    return;
  }
  if ((b = q('[data-bnpl-skip]'))) { const t = state.transactions.find(x => x.id === b.dataset.bnplSkip); if (t) { t.bnplSkip = true; t.updatedAt = Date.now(); saveState({ tx: [t.id] }); renderAll(); } return; }
  if ((b = q('[data-bnpl-del]'))) { askConfirm('حذف خطة الأقساط؟', 'العمليات نفسها تبقى، بس ما أتابع الأقساط الباقية.', () => { state.bnplPlans = bnplPlans().filter(p => p.id !== b.dataset.bnplDel); saveState(); renderAll(); }); return; }
  if ((b = q('[data-refund-done]'))) { const t = state.transactions.find(x => x.id === b.dataset.refundDone); if (t) { t.refundedBy = 'manual'; t.updatedAt = Date.now(); saveState({ tx: [t.id] }); renderAll(); } return; }
  if (q('#zk-paid')) { const r = zakat({ wealth: 0, goldGram: 1, start: state.zakat.start, today: todayKey() }); state.zakat = { ...state.zakat, start: r.next === todayKey() ? keyOf(addDays(parseKey(r.next), 354)) : r.next }; saveState(); renderAll(); showToast('تقبّل الله، بدأ حول جديد'); return; }
  if ((b = q('[data-season-off]'))) { setSeason(b.dataset.seasonOff, { off: true }); renderSeasonsFund(); return; }
  if ((b = q('[data-season-on]'))) { setSeason(b.dataset.seasonOn, { off: false }); renderSeasonsFund(); return; }
});

// split one purchase across two categories (a supermarket bill: food and cleaning)
document.getElementById('te-split').addEventListener('click', () => {
  const f = document.getElementById('te-split-form');
  f.classList.toggle('hidden');
  const sel = document.getElementById('te-split-cat');
  sel.innerHTML = Object.entries(state.categoryBudgets).map(([k, c]) => `<option value="${esc(k)}">${esc(c.label)}</option>`).join('');
  document.getElementById('te-split-amt').focus();
});
document.getElementById('te-split-do').addEventListener('click', () => {
  const old = state.transactions.find(x => x.id === editingTxId);
  const part = Math.round((parseFloat(document.getElementById('te-split-amt').value) || 0) * 100) / 100;
  if (!old || old.kind !== 'out') { showToast('التقسيم للمشتريات بس'); return; }
  if (!(part > 0 && part < old.amount)) { showToast(`اكتب مبلغ أقل من ${fmt2.format(old.amount)}`); return; }
  const cat = document.getElementById('te-split-cat').value, now = Date.now();
  const { fp, balanceAfter, obligationId, ...rest } = old;
  const nt = { ...rest, id: 'tx_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8), amount: part, category: cat, bucket: bucketForCategory(cat, old.bucket), splitOf: old.id, createdAt: (old.createdAt || now) + 1, updatedAt: now };
  delete nt.needsCategory;
  old.amount = Math.round((old.amount - part) * 100) / 100; old.updatedAt = now;
  state.transactions.splice(state.transactions.indexOf(old) + 1, 0, nt);
  saveState({ tx: [old.id, nt.id] });
  closeTxEditor(); renderAll(); showToast(`تقسمت: ${fmt2.format(old.amount)} + ${fmt2.format(part)} ${catLabel(cat)}`);
});

// ---------- Transactions ----------
function checkDuplicateGuard(tx) {
  const dup = state.transactions.find(t => t.kind === tx.kind && t.date === tx.date && Math.abs(Number(t.amount) - Number(tx.amount)) < 0.01 &&
    String(t.merchant || '').toLowerCase() === String(tx.merchant || '').trim().toLowerCase());
  if (dup) {
    document.getElementById('guard-msg').textContent = `فيه عملية مطابقة بتاريخ ${tx.date} بمبلغ ${fmt2.format(tx.amount)} ر.س لدى "${tx.merchant}". تأكد أنه ليس خصماً مكرراً، أو احذف أحدهما من السجل.`;
    document.getElementById('guard-banner').classList.remove('hidden');
  }
}
function obligationCovered(ob, cycle) {
  const sum = state.transactions.filter(t => t.kind === 'out' && t.obligationId === ob.id && inWindow(t.date, cycle)).reduce((s, t) => s + Number(t.amount || 0), 0);
  return sum >= Number(ob.amount || 0) - 1;
}
function normalizeTx(input) {
  const val = parseFloat(input.amount);
  if (isNaN(val) || val <= 0) return null;
  const kind = ['in', 'out', 'transfer', 'claim'].includes(input.kind) ? input.kind : 'out';
  const merchant = String(input.merchant || (kind === 'in' ? 'إيداع' : kind === 'transfer' ? 'تحويل بين حساباتك' : 'عملية سحب')).trim().slice(0, 60);
  const hour = typeof input.hour === 'number' ? input.hour : null;
  return {
    kind,
    date: /^\d{4}-\d{2}-\d{2}$/.test(input.date || '') ? input.date : todayKey(),
    hour, period: currentTimePeriod(hour ?? undefined),
    amount: Math.round(val * 100) / 100,
    merchant,
    bucket: kind === 'out' ? (BUCKET_META[input.bucket] ? input.bucket : 'daily') : null,
    category: kind === 'in' ? (INCOME_CATS[input.category] ? input.category : 'in_other')
      : kind === 'transfer' ? 'transfer'
      : (state.categoryBudgets[input.category] || EXTRA_OUT_CATS[input.category] ? input.category : (state.categoryBudgets[detectCategory(merchant)] ? detectCategory(merchant) : 'other')),
    cardId: input.cardId || state.cards[0]?.id || null,
    currency: input.currency || 'SAR', originalAmount: input.originalAmount ?? null, fxApprox: !!input.fxApprox,
    obligationId: kind === 'out' ? (input.obligationId || null) : null,
    accountId: input.accountId || null, toAccountId: kind === 'transfer' ? (input.toAccountId || null) : null,
    accountDigits: input.accountDigits || null, balanceAfter: Number.isFinite(input.balanceAfter) ? input.balanceAfter : null, invest: kind === 'transfer' ? (input.invest || null) : null, savings: kind === 'transfer' ? (input.savings || null) : null, ewallet: kind === 'transfer' ? (input.ewallet || null) : null, walletName: input.walletName || null, broker: input.broker || null,
    ...(kind === 'claim' ? {
      category: 'claim', bucket: null, issuer: String(input.issuer || merchant).slice(0, 40), ref: input.ref || null,
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate || '') ? input.dueDate : null, overdue: !!input.overdue,
      note: input.note || null, status: input.status === 'paid' ? 'paid' : 'open', reminders: input.reminders || 1,
    } : {}),
  };
}
function addTransaction(input, opts = {}) {
  const base = normalizeTx(input);
  if (!base) return null;
  if (input.fp && state.transactions.some(t => t.fp === input.fp)) { if (!opts.silent) showToast('هذه الرسالة مسجلة من قبل'); return null; }
  const now = Date.now();
  const tx = { id: 'tx_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 8), ...base, source: input.source || 'manual', fp: input.fp || null, createdAt: now, updatedAt: now,
    ...(input.goalId ? { goalId: input.goalId } : {}), ...(input.external ? { external: true } : {}),
    ...(input.needsCategory ? { needsCategory: true } : {}), ...(input.merchantRaw ? { merchantRaw: input.merchantRaw } : {}),
    ...(input.budgetId !== undefined ? { budgetId: input.budgetId } : {}), ...(input.noAccount ? { noAccount: true } : {}) };
  if (tx.kind !== 'claim') checkDuplicateGuard(tx);
  state.transactions.unshift(tx);
  const changed = [tx.id];
  let settled = null;
  if (tx.kind === 'out') {
    settled = state.transactions.find(c => c.kind === 'claim' && claimMatchesPayment(c, tx, input.raw || ''));
    if (settled) { settled.status = 'paid'; settled.paidTxId = tx.id; settled.paidDate = tx.date; changed.push(settled.id); }
  }
  saveState({ tx: changed });
  const ob = tx.obligationId && state.obligations.find(o => o.id === tx.obligationId);
  if (ob && !ob.paid && obligationCovered(ob, computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date()))) { ob.paid = true; ob.paidAt = Date.now(); saveState(); }
  renderAll();
  if (ob && !opts.silent) { showToast(`تم خصم ${fmt2.format(tx.amount)} ر.س · سداد ${ob.name} (ما ينحسب من اليومي)`); return tx; }
  if (settled && !opts.silent) { showToast(`تم خصم ${fmt2.format(tx.amount)} ر.س · سُددت مطالبة ${settled.issuer}`); return tx; }
  if (tx.kind === 'claim') { if (!opts.silent) showToast(`أُضيفت مطالبة ${tx.issuer} ${fmt2.format(tx.amount)} ر.س`); return tx; }
  if (!opts.silent) showToast(tx.kind === 'in' ? `تم تسجيل إيداع ${fmt2.format(tx.amount)} ر.س` : tx.kind === 'transfer' ? `تم تسجيل تحويل ${fmt2.format(tx.amount)} ر.س` : `تم خصم ${fmt2.format(tx.amount)} ر.س من ${BUCKET_META[tx.bucket].label}`);
  return tx;
}
function deleteTransactions(ids) {
  const set = new Set(ids);
  state.transactions = state.transactions.filter(t => !set.has(t.id));
  saveState({ del: ids });
}

// ---------- Import review ----------
function setParseStatus(msg, tone) {
  const el = document.getElementById('parse-status');
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
  el.className = `text-xs ${tone === 'err' ? 'text-amber-300' : 'text-slate-400'}${msg ? '' : ' hidden'}`;
}
function renderImportReview() {
  const box = document.getElementById('import-review');
  box.classList.toggle('hidden', pendingImports.length === 0);
  if (!pendingImports.length) return;
  const outCats = outCategoryEntries().map(([k, l]) => [k, { label: l }]);
  document.getElementById('import-list').innerHTML = pendingImports.map((p, i) => {
    const isIn = p.kind === 'in', isTr = p.kind === 'transfer', isCl = p.kind === 'claim';
    return `<div class="surface-soft rounded-lg p-2.5 space-y-2">
      <div class="flex items-center gap-2">
        <input type="checkbox" data-imp-check="${i}" ${p.checked ? 'checked' : ''} class="w-4 h-4 accent-emerald-500" aria-label="تحديد العملية" />
        <button type="button" data-imp-kind="${i}" title="اضغط لتغيير النوع" class="px-2 py-0.5 rounded text-[11px] font-bold ${isCl ? 'bg-amber-500/20 text-amber-300' : isIn ? 'bg-emerald-500/20 text-emerald-300' : isTr ? 'bg-slate-500/30 text-slate-200' : 'bg-rose-500/20 text-rose-300'}">${isCl ? 'مطالبة' : isIn ? 'إيداع' : isTr ? 'تحويل' : 'سحب'}</button>
        <span class="text-sm font-bold num ${isIn ? 'text-emerald-400' : 'text-white'}">${fmt2.format(p.amount)} ر.س</span>
        <span class="text-xs text-slate-300 truncate min-w-0 flex-1">${esc(p.merchant)}</span>
        <span class="text-[11px] text-slate-500 num shrink-0">${esc(p.date)}</span>
      </div>
      ${isCl ? `<p class="text-[11px] text-amber-200/80">مبلغ مستحق عليك${p.dueDate ? ' · يستحق ' + esc(p.dueDate) : p.overdue ? ' · متأخر' : ''}${p.ref ? ' · رقم ' + esc(p.ref) : ''}. ما يُحسب صرفاً لين تدفعه.</p>` : isTr ? '<p class="text-[11px] text-slate-400">تحويل بين حساباتك: لا يُحسب صرفاً ولا دخلاً.</p>' : isIn ? `<select data-imp-cat="${i}" aria-label="نوع الإيداع" class="w-full rounded-md border border-[#263530] bg-[#0e1412] px-2 py-1 text-xs text-white">${Object.entries(INCOME_CATS).map(([k, l]) => `<option value="${k}" ${p.category === k ? 'selected' : ''}>${l}</option>`).join('')}</select>`
        : `<div class="grid grid-cols-2 gap-1.5">
            <select data-imp-bucket="${i}" aria-label="الصندوق" class="rounded-md border border-[#263530] bg-[#0e1412] px-2 py-1 text-xs text-white">${Object.entries(BUCKET_META).map(([k, b]) => `<option value="${k}" ${p.bucket === k ? 'selected' : ''}>${b.label}</option>`).join('')}</select>
            <select data-imp-cat="${i}" aria-label="الفئة" class="rounded-md border border-[#263530] bg-[#0e1412] px-2 py-1 text-xs text-white">${outCats.map(([k, c]) => `<option value="${esc(k)}" ${p.category === k ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select>
          </div>`}
    </div>`;
  }).join('');
  const n = pendingImports.filter(p => p.checked).length;
  document.getElementById('btn-import-approve').textContent = `اعتماد المحدد (${n})`;
}
function setPending(items, source) {
  pendingImports = items.map(p => ({ ...p, checked: true, source }));
  renderImportReview();
}

// ---------- Assistant (sample capability) ----------
let samplePromise = null;
function claudeSample() {
  if (!samplePromise) {
    samplePromise = (async () => {
      try { return (window.claude && window.claude.use) ? await window.claude.use('sample') : null; } catch (e) { return null; }
    })();
  }
  return samplePromise;
}
async function fileToJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { media_type: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] };
  } finally { URL.revokeObjectURL(url); }
}
function hostError(r, j) {
  const code = j && j.error === 'rate_limited' ? 'rate_limited' : (r.status === 401 ? 'not_granted' : (j && j.error === 'gateway_inactive' ? 'gateway_inactive' : 'failed'));
  return { code };
}
const hostedSample = Object.assign(async (input, opts = {}) => {
  const messages = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
  const r = await api('/api/assistant', { method: 'POST', json: { mode: 'chat', messages } });
  if (!r.ok) throw hostError(r, await r.json().catch(() => null));
  const reader = r.body.getReader(), dec = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const delta = dec.decode(value, { stream: true });
    text += delta;
    if (opts.onText) opts.onText({ text, delta });
  }
  return { text, truncated: false };
}, {
  async json(prompt, opts = {}) {
    let images;
    if (opts.images) images = await Promise.all(Array.from(opts.images).slice(0, 5).map(fileToJpeg));
    const r = await api('/api/assistant', { method: 'POST', json: { mode: 'parse', prompt: prompt + '\nأعد JSON فقط بدون أي نص قبله أو بعده.', images } });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw hostError(r, j);
    const m = String(j.text || '').match(/\{[\s\S]*\}/);
    return JSON.parse(m ? m[0] : j.text);
  },
  async limits() { return { images: { maxCount: 5 } }; }
});
async function getSample() {
  const s = await claudeSample();
  if (s) return s;
  await hostReady;
  return HOST.owner ? hostedSample : null;
}

// ---------- One-tap linking (Shortcuts / Tasker) and device keys ----------
// iCloud link of a ready-made shortcut. When set, "تجهيز الربط" opens it after copying the personal link.
// The shared iCloud shortcut. It holds no one's link: on install it asks for the person's own inbox link
// (an Import Question), which the button below puts on the clipboard first.
const SHORTCUT_TEMPLATE_URL = 'https://www.icloud.com/shortcuts/cf2d263abf224c839ee6dd378a50397b';
const inboxUrl = token => location.origin + '/api/inbox/' + token;
function randomKey(prefix) {
  const b = new Uint8Array(24); crypto.getRandomValues(b);
  return prefix + Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}
function setOwnerKey(key) { HOST.key = key; ls.set('budget_owner_key', key); }
function resetSyncMeta() { syncMeta = { cursor: 0, dirty: {}, del: {}, settingsDirty: false, dropPending: [] }; persistSyncMeta(); }

function showRecovery(code) {
  const m = document.getElementById('recovery-modal');
  document.getElementById('recovery-code').textContent = code;
  const ok = document.getElementById('recovery-saved'), close = document.getElementById('recovery-close');
  ok.checked = false; close.disabled = true;
  m.classList.remove('hidden'); m.classList.add('flex');
}
document.getElementById('recovery-copy').addEventListener('click', () => copyText(document.getElementById('recovery-code').textContent));
document.getElementById('recovery-saved').addEventListener('change', e => { document.getElementById('recovery-close').disabled = !e.target.checked; });
document.getElementById('recovery-close').addEventListener('click', () => { const m = document.getElementById('recovery-modal'); m.classList.add('hidden'); m.classList.remove('flex'); });

async function oneTapSetup() {
  await refreshHost();
  if (!HOST.available) { showToast('افتح التطبيق من رابطه على الإنترنت لتجهيز الربط'); return; }
  if (HOST.claimed && !HOST.owner) { renderHostPanel(); switchTab('bank'); showToast('التطبيق مربوط بجهاز آخر. أدخل المفتاح أو رمز الاسترداد'); return; }
  try {
    if (!HOST.claimed) {
      const key = randomKey('sb_'), recovery = randomKey('rc_');
      const r = await fetch('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'claim', key, recovery }) });
      if (!r.ok) { await refreshHost(); renderHostPanel(); showToast(r.status === 409 ? 'التطبيق مربوط بجهاز آخر' : 'تعذر التفعيل'); return; }
      setOwnerKey(key); HOST.claimed = HOST.owner = true;
      resetSyncMeta();
      state.transactions.forEach(t => { syncMeta.dirty[t.id] = 1; });
      syncMeta.settingsDirty = true; persistSyncMeta();
      showRecovery(recovery);
    }
    let token = ls.get('budget_inbox_token');
    if (!token || !HOST.hasInbox) token = await newInboxToken();
    HOST.hasInbox = true;
    renderHostPanel();
    switchTab('bank');
    syncNow();
    if (SHORTCUT_TEMPLATE_URL) {
      showToast('تم التجهيز. الخطوة الجاية: اضغط «أضف الاختصار»');
      const b = document.getElementById('btn-open-shortcuts');
      b.classList.add('ring-2', 'ring-emerald-400'); b.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else copyText(inboxUrl(token));
  } catch (e) { showToast('تعذر التجهيز، تأكد من الاتصال'); }
}
async function newInboxToken() {
  const r = await api('/api/setup', { method: 'POST', json: { action: 'inbox-token' } });
  if (!r.ok) throw new Error('token');
  const token = (await r.json()).token;
  ls.set('budget_inbox_token', token);
  return token;
}

function renderHostPanel() {
  const show = (id, on) => document.getElementById(id).classList.toggle('hidden', !on);
  show('host-off', !HOST.available);
  show('host-setup', HOST.available && !HOST.claimed);
  show('host-join', HOST.available && HOST.claimed && !HOST.owner);
  show('host-ready', HOST.owner);
  const badge = document.getElementById('host-badge');
  badge.textContent = HOST.owner ? 'مربوط' : HOST.available ? (HOST.claimed ? 'هذا الجهاز غير مربوط' : 'غير مجهّز') : 'غير متاح هنا';
  badge.className = `px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${HOST.owner ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-slate-300'}`;
  const pToken = HOST.owner ? ls.get('budget_inbox_token') : null;
  document.getElementById('private-link').textContent = pToken ? inboxUrl(pToken) : (HOST.owner ? 'اضغط «رابط جديد» تحت لإنشاء رابط لهذا الجهاز' : 'ما جهّزت الربط بعد، اضغط تجهيز الربط وبيظهر هنا');
  document.getElementById('btn-copy-private').classList.toggle('hidden', !pToken);
  document.getElementById('btn-private-setup').classList.toggle('hidden', !!HOST.owner || !HOST.available || (HOST.claimed && !HOST.owner));
  if (HOST.owner) {
    renderSiri();
    const token = ls.get('budget_inbox_token');
    document.getElementById('host-endpoint').textContent = token ? inboxUrl(token) : 'أنشئ رابطاً جديداً لهذا الجهاز';
    document.getElementById('host-endpoint-copy').disabled = !token;
    document.getElementById('host-key').textContent = HOST.key;
  }
  renderServerPending();
}

function renderServerPending() {
  const box = document.getElementById('server-pending');
  if (!box) return;
  box.classList.toggle('hidden', !serverPending.length);
  document.getElementById('server-pending-count').textContent = serverPending.length;
  document.getElementById('server-pending-list').innerHTML = serverPending.map(p => `
    <div class="surface-soft rounded-lg p-2.5 space-y-2">
      <p class="text-xs text-slate-200 chat-text">${esc(String(p.text).slice(0, 300))}</p>
      <div class="flex flex-wrap gap-1.5">
        <button type="button" data-pend-ai="${esc(p.id)}" class="px-2.5 py-1 rounded-lg bg-sky-500/20 text-sky-200 text-[11px] font-bold">تحليل بالمساعد</button>
        <button type="button" data-pend-edit="${esc(p.id)}" class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">نقل للمربع وتعديله</button>
        <button type="button" data-pend-drop="${esc(p.id)}" class="px-2.5 py-1 rounded-lg bg-rose-500/10 text-rose-300 text-[11px]">ليست عملية</button>
      </div>
    </div>`).join('');
}
function dropServerPending(id) {
  syncMeta.dropPending.push(id); persistSyncMeta();
  serverPending = serverPending.filter(p => p.id !== id);
  renderServerPending(); scheduleSync(300);
}
document.getElementById('server-pending-list').addEventListener('click', e => {
  const ai = e.target.closest('[data-pend-ai]'), ed = e.target.closest('[data-pend-edit]'), dr = e.target.closest('[data-pend-drop]');
  const id = (ai || ed || dr)?.dataset.pendAi || (ai || ed || dr)?.dataset.pendEdit || (ai || ed || dr)?.dataset.pendDrop;
  const item = serverPending.find(p => p.id === id);
  if (!item) return;
  if (dr) { dropServerPending(id); return; }
  if (ed) { document.getElementById('sms-input').value = item.text; dropServerPending(id); setParseStatus('عدّل النص إذا لزم، ثم اضغط "تحليل الرسائل".'); return; }
  aiParse({ text: item.text, pendingId: id });
});

document.getElementById('btn-one-tap').addEventListener('click', oneTapSetup);
function linkThisDevice() { if (HOST.claimed && !HOST.owner) { switchTab('bank'); document.getElementById('host-recovery-input').focus(); } else oneTapSetup(); }
document.getElementById('host-endpoint-copy').addEventListener('click', () => { const t = ls.get('budget_inbox_token'); if (t) copyText(inboxUrl(t)); });
document.getElementById('host-key-copy').addEventListener('click', () => copyText(HOST.key));
document.getElementById('shortcut-link').textContent = SHORTCUT_TEMPLATE_URL;
document.getElementById('btn-copy-shortcut').addEventListener('click', () => copyText(SHORTCUT_TEMPLATE_URL));
document.getElementById('btn-copy-private').addEventListener('click', () => { const t = ls.get('budget_inbox_token'); if (t) copyText(inboxUrl(t)); });
document.getElementById('btn-private-setup').addEventListener('click', oneTapSetup);
document.getElementById('btn-open-shortcut-link').addEventListener('click', async () => {
  const t = ls.get('budget_inbox_token');
  if (t) { await copyText(inboxUrl(t)); showToast('نسخت رابطك الخاص. لما يسألك الاختصار عنه اضغط Paste'); setTimeout(() => { location.href = SHORTCUT_TEMPLATE_URL; }, 1200); }
  else location.href = SHORTCUT_TEMPLATE_URL;
});
document.getElementById('btn-open-shortcuts').addEventListener('click', async () => {
  const t = ls.get('budget_inbox_token');
  if (SHORTCUT_TEMPLATE_URL && t) {
    await copyText(inboxUrl(t));
    showToast('نسخت رابطك. لما يسألك الاختصار عن الرابط اضغط لصق (Paste)');
    setTimeout(() => { location.href = SHORTCUT_TEMPLATE_URL; }, 1200);
    return;
  }
  location.href = SHORTCUT_TEMPLATE_URL || 'shortcuts://create-shortcut';
});
document.getElementById('btn-new-inbox').addEventListener('click', () => {
  askConfirm('رابط ربط جديد', 'الرابط القديم يتوقف، ولازم تحدّث الرابط داخل الاختصار.', async () => {
    try { const t = await newInboxToken(); renderHostPanel(); copyText(inboxUrl(t)); } catch (e) { showToast('تعذر إنشاء الرابط'); }
  });
});
document.getElementById('btn-inbox-test').addEventListener('click', async () => {
  const token = ls.get('budget_inbox_token');
  if (!token) { showToast('أنشئ رابط الربط أولاً'); return; }
  const status = document.getElementById('inbox-status');
  status.textContent = 'جارٍ الإرسال…';
  try {
    const r = await fetch(inboxUrl(token), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: `شراء عبر Apple Pay بمبلغ 1.00 SAR لدى تجربة الربط ${new Date().toLocaleTimeString('en-GB')}` }) });
    const j = await r.json();
    status.textContent = r.ok ? `الخادم رد: ${j.message}` : 'الرابط غير صحيح';
    syncNow();
  } catch (e) { status.textContent = 'تعذر الإرسال'; }
});
document.getElementById('btn-rotate-key').addEventListener('click', () => {
  askConfirm('تغيير مفتاح الربط', 'الأجهزة الأخرى تحتاج المفتاح الجديد. رابط الاختصار ما يتغير.', async () => {
    const newKey = randomKey('sb_');
    const r = await api('/api/setup', { method: 'POST', json: { action: 'rotate', newKey } }).catch(() => null);
    if (!r || !r.ok) { showToast('تعذر تغيير المفتاح'); return; }
    setOwnerKey(newKey); renderHostPanel(); showToast('تم تغيير المفتاح');
  });
});
document.getElementById('btn-unlink-device').addEventListener('click', () => {
  askConfirm('فصل هذا الجهاز', 'تبقى البيانات على الخادم وعلى أجهزتك الأخرى. هذا الجهاز يتوقف عن المزامنة.', () => {
    setOwnerKey(''); ls.set('budget_inbox_token', ''); ls.set('budget_siri_token', ''); HOST.owner = false; resetSyncMeta(); renderHostPanel(); setSyncStatus('محفوظة على هذا الجهاز فقط');
  });
});
document.getElementById('btn-wipe-server').addEventListener('click', () => {
  askConfirm('حذف كل بياناتك من الخادم', 'تنحذف العمليات والإعدادات من الخادم ويتوقف الربط والاختصار. النسخة على هذا الجهاز تبقى.', async () => {
    const r = await api('/api/setup', { method: 'POST', json: { action: 'wipe' } }).catch(() => null);
    if (!r || !r.ok) { showToast('تعذر الحذف'); return; }
    setOwnerKey(''); ls.set('budget_inbox_token', ''); ls.set('budget_siri_token', ''); resetSyncMeta();
    await refreshHost(); renderHostPanel(); showToast('تم حذف بياناتك من الخادم');
  });
});
async function joinWith(key) {
  const prev = HOST.key; HOST.key = key;
  try {
    const j = await (await api('/api/setup')).json();
    if (!j.owner) { HOST.key = prev; return false; }
  } catch (e) { HOST.key = prev; return false; }
  askConfirm('ربط هذا الجهاز', 'تنعرض بياناتك المحفوظة على الخادم، والبيانات الحالية على هذا الجهاز تُستبدل.', () => {
    setOwnerKey(key); HOST.owner = true; HOST.claimed = true;
    resetSyncMeta();
    state.transactions = []; state._settingsAt = 0;
    renderHostPanel(); renderAll(); syncNow();
    showToast('تم ربط الجهاز، جارٍ تنزيل بياناتك');
  });
  return true;
}
document.getElementById('btn-host-join').addEventListener('click', async () => {
  const key = document.getElementById('host-key-input').value.trim();
  if (!/^sb_[0-9a-f]{40,}$/i.test(key)) { showToast(key.startsWith('rc_') ? 'هذا رمز استرداد: الصقه في الخانة الثانية واضغط استرداد' : 'المفتاح يبدأ بـ sb_ وتلقاه في تبويب ربط البنك بجهازك المربوط'); return; }
  if (!(await joinWith(key))) showToast('المفتاح غير صحيح');
});
document.getElementById('btn-host-recover').addEventListener('click', async () => {
  const recovery = document.getElementById('host-recovery-input').value.trim();
  if (!/^rc_[0-9a-f]{40,}$/i.test(recovery)) { showToast(recovery.startsWith('sb_') ? 'هذا مفتاح ربط: الصقه في الخانة الأولى واضغط ربط بالمفتاح' : 'رمز الاسترداد يبدأ بـ rc_ وهو اللي حفظته أول مرة'); return; }
  const newKey = randomKey('sb_');
  const r = await fetch('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'recover', recovery, newKey }) }).catch(() => null);
  if (!r || !r.ok) { showToast('رمز الاسترداد غير صحيح'); return; }
  await joinWith(newKey);
  showToast('تم إنشاء مفتاح جديد. الأجهزة الأخرى تحتاجه');
});

// ---------- Bills and overdue reminders ----------
function renderClaims() {
  const open = state.transactions.filter(t => t.kind === 'claim' && t.status === 'open')
    .sort((a, b) => (b.overdue - a.overdue) || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')));
  const box = document.getElementById('claims-card');
  box.classList.toggle('hidden', !open.length);
  if (!open.length) return;
  const today = todayKey();
  document.getElementById('claims-total').textContent = `${fmt2.format(open.reduce((s, c) => s + Number(c.amount || 0), 0))} ر.س`;
  document.getElementById('claims-list').innerHTML = open.map(c => {
    const late = c.overdue || (c.dueDate && c.dueDate < today);
    const when = c.dueDate ? `يستحق ${esc(c.dueDate)}` : late ? 'متأخرة' : 'بدون تاريخ استحقاق';
    return `<div class="surface-soft rounded-xl p-3 space-y-2 ${late ? 'border-rose-500/40' : ''}">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="text-sm font-bold text-white truncate">${esc(c.issuer || c.merchant)}</div>
          <div class="text-[11px] ${late ? 'text-rose-300' : 'text-slate-400'}">${when}${c.ref ? ' · رقم ' + esc(c.ref) : ''}${(c.reminders || 1) > 1 ? ` · ${Number(c.reminders)} تذكيرات` : ''}</div>
          ${c.note ? `<div class="text-[11px] text-emerald-300 mt-0.5">${esc(c.note)}</div>` : ''}
        </div>
        <span class="text-base font-bold num ${late ? 'text-rose-300' : 'text-amber-200'} shrink-0">${fmt2.format(c.amount)} ر.س</span>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <button type="button" data-claim-paid="${esc(c.id)}" class="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-200 text-[11px] font-bold">دفعتها</button>
        <button type="button" data-claim-ob="${esc(c.id)}" class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">تتكرر شهرياً: أضفها للالتزامات</button>
        <button type="button" data-claim-goal="${esc(c.id)}" class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">أضفها للديون</button>
        <button type="button" data-claim-del="${esc(c.id)}" class="px-2.5 py-1 rounded-lg text-slate-400 hover:text-rose-300 text-[11px]">حذف</button>
      </div>
    </div>`;
  }).join('');
}
document.getElementById('claims-list').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const id = b.dataset.claimPaid || b.dataset.claimOb || b.dataset.claimGoal || b.dataset.claimDel;
  const c = state.transactions.find(t => t.id === id); if (!c) return;
  if (b.dataset.claimDel) { deleteTransactions([id]); renderAll(); showToast('تم حذف المطالبة'); return; }
  if (b.dataset.claimPaid) {
    askConfirm('تأكيد السداد', `تعلّم مطالبة ${c.issuer} (${fmt2.format(c.amount)} ر.س) كمسددة. لو جات رسالة السداد من البنك تنسجل كمصروف لحالها.`, () => {
      c.status = 'paid'; c.paidDate = todayKey(); saveState({ tx: [id] }); renderAll(); showToast('تم');
    });
    return;
  }
  if (b.dataset.claimOb) {
    if (!state.obligations.some(o => o.name === c.issuer)) state.obligations.push({ id: 'ob_' + Date.now(), name: c.issuer, amount: Number(c.amount), paid: false });
    saveState(); renderAll(); showToast(`أُضيفت ${c.issuer} للالتزامات الشهرية`); return;
  }
  if (b.dataset.claimGoal) {
    state.goals.push({ id: 'g_' + Date.now(), name: `${c.issuer}${c.ref ? ' ' + c.ref : ''}`, type: 'debt', target: Number(c.amount), paid: 0 });
    saveState(); renderAll(); showToast(`أُضيفت ${c.issuer} لخطة الديون`);
  }
});

// ---------- Wallet: accounts and investments (kept apart from the spending budget) ----------
const accountOptions = (sel, empty) => (empty ? `<option value="">${empty}</option>` : '') + (state.accounts || []).filter(a => !a.archived)
  .map(a => `<option value="${esc(a.id)}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}${a.type === 'broker' ? ' (أسهم)' : a.type === 'savings' ? ' (ادخار)' : a.type === 'ewallet' ? ' (محفظة)' : ''}</option>`).join('');
function agoAr(ts) {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (m < 1) return 'الحين';
  if (m < 60) return `قبل ${m} دقيقة`;
  const h = Math.round(m / 60);
  if (h < 24) return `قبل ${h} ساعة`;
  const d = new Date(ts); return `بتاريخ ${d.getDate()}/${d.getMonth() + 1}`;
}
function accountTypeOf(tx) {
  if (!(state.accounts || []).length) return 'bank';
  return (state.accounts.find(a => a.id === accountOf(tx, state)) || {}).type || 'bank';
}
function holderOf(tx) { return tx.kind === 'out' ? (state.cards.find(c => c.id === tx.cardId)?.holder || '') : ''; }
function money2(v) { return `${v < 0 ? '-' : ''}${fmt2.format(Math.abs(v))} ر.س`; }

function renderWallet() {
  const accounts = (state.accounts || []).filter(a => !a.archived);
  const bal = computeBalances(state);
  let bank = 0, savings = 0, invest = 0, cost = 0, holdVal = 0;
  for (const a of accounts) {
    const b = bal[a.id];
    if (a.type === 'bank' || a.type === 'ewallet') bank += b.balance; else if (a.type === 'savings') savings += b.balance; else { invest += b.balance + b.holdingsValue; holdVal += b.holdingsValue; cost += b.holdingsCost; }
  }
  const owed = state.transactions.filter(t => t.kind === 'claim' && t.status === 'open').reduce((s, c) => s + Number(c.amount || 0), 0);
  document.getElementById('w-bank').textContent = money2(bank);
  document.getElementById('w-savings').textContent = money2(savings);
  document.getElementById('w-invest').textContent = money2(invest);
  const pl = holdVal - cost;
  const plEl = document.getElementById('w-invest-pl');
  plEl.textContent = cost ? `الأسهم ${pl >= 0 ? 'ربح' : 'خسارة'} ${money2(Math.abs(pl))} (${(pl / cost * 100).toFixed(1)}%)` : '';
  plEl.className = `text-xs mt-1 num ${pl >= 0 ? 'text-emerald-300' : 'text-rose-300'}`;
  const net = bank + savings + invest - owed;
  const netEl = document.getElementById('w-net');
  netEl.textContent = money2(net); netEl.className = `text-xl font-bold num ${net < 0 ? 'text-rose-300' : 'text-emerald-300'}`;
  logNetWorth(net); renderNetHistory();
  luxWealth = { net, bank, savings, invest, owed };
  document.getElementById('w-net-sub').textContent = owed ? `بعد خصم مطالبات مستحقة ${money2(owed)}` : '';
  const year = String(new Date().getFullYear());
  const divs = state.transactions.filter(t => t.kind === 'in' && t.category === 'in_dividend' && String(t.date || '').startsWith(year));
  const divTotal = divs.reduce((s, t) => s + Number(t.amount || 0), 0);
  if (divTotal) plEl.textContent = [plEl.textContent, `توزيعات أرباح ${year}: ${money2(divTotal)} (${divs.length})`].filter(Boolean).join(' · ');

  const list = document.getElementById('accounts-list');
  document.getElementById('btn-rebase-all').classList.add('hidden');
  list.innerHTML = accounts.length ? accounts.map(a => {
    const b = bal[a.id];
    const since = new Date(Number(a.openingAt) || Date.now());
    const total = a.type === 'broker' ? b.balance + b.holdingsValue : b.balance;
    return `<div class="surface-soft rounded-xl p-3 space-y-2">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap"><span class="text-sm font-bold text-white">${esc(a.name)}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] ${a.type === 'broker' ? 'bg-sky-500/20 text-sky-300' : a.type === 'ewallet' ? 'bg-violet-500/20 text-violet-300' : a.type === 'savings' ? 'bg-amber-400/15 text-amber-200' : 'bg-emerald-500/15 text-emerald-300'}">${ACCOUNT_TYPES[a.type] || ''}</span>
            ${a.digits ? `<span class="text-[11px] text-slate-500 num">*${esc(a.digits)}</span>` : ''}</div>
          ${b.source === 'bank'
            ? `<div class="text-[11px] text-emerald-300 num">✓ رصيد البنك من آخر رسالة ${agoAr(b.asOf)}${b.count ? ` · + ${b.count} عملية بعدها` : ''}</div>`
            : `<div class="text-[11px] text-amber-300/90 num">محسوب: بدأ من ${money2(Number(a.opening) || 0)} في ${since.getDate()}/${since.getMonth() + 1} · ${b.count} عملية بعدها · ما وصلت رسالة فيها الرصيد</div>`}
          ${a.type === 'broker' ? `<div class="text-[11px] text-slate-400 num">كاش ${money2(b.balance)} + أسهم ${money2(b.holdingsValue)}</div>` : ''}
        </div>
        <span class="text-lg font-bold num shrink-0 ${total < 0 ? 'text-rose-300' : 'text-white'}">${money2(total)}</span>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <input data-acc-rebase="${esc(a.id)}" type="number" step="0.01" placeholder="الرصيد الصحيح الآن" aria-label="تحديث الرصيد" class="w-36 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1 text-xs num" />
        <button type="button" data-acc-rebase-btn="${esc(a.id)}" class="px-2.5 py-1 rounded-lg bg-white/10 text-white text-[11px]">تحديث الرصيد</button>
        <button type="button" data-rename="acc:${esc(a.id)}" class="px-2.5 py-1 rounded-lg text-slate-300 hover:text-white text-[11px]">تعديل</button>
        <button type="button" data-acc-del="${esc(a.id)}" class="px-2.5 py-1 rounded-lg text-slate-400 hover:text-rose-300 text-[11px]">حذف</button>
      </div>
    </div>`;
  }).join('') : '<p class="text-xs text-slate-500 py-3 text-center">أضف حساباتك برصيدها الحالي، مثلاً الحساب الرئيسي وحساب الادخار.</p>';

  const brokers = accounts.filter(a => a.type === 'broker');
  document.getElementById('h-account').innerHTML = brokers.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('') || '<option value="">أضف محفظة أسهم أولاً</option>';
  const hl = document.getElementById('holdings-list');
  if (!(document.activeElement && hl.contains(document.activeElement))) {
    const rows = brokers.flatMap(a => (a.holdings || []).map(h => ({ a, h })));
    hl.innerHTML = rows.length ? rows.map(({ a, h }) => {
      const price = Number(h.price) || Number(h.avgCost) || 0, qty = Number(h.qty) || 0, c = Number(h.avgCost) || 0;
      const p = c ? (price - c) / c * 100 : 0;
      return `<div class="surface-soft rounded-xl p-3 space-y-2">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0"><div class="text-sm font-bold text-white"><span class="num">${esc(h.symbol)}</span> ${esc(h.name || '')}</div>
            <div class="text-[11px] text-slate-400 num">${esc(a.name)}${h.priceAt ? ` · السعر من تحليل ${esc(String(h.priceAt).slice(0, 10))}` : ''}</div></div>
          <div class="text-left shrink-0"><div class="text-sm font-bold text-white num">${money2(qty * price)}</div><div class="text-[11px] num ${p >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${p >= 0 ? '+' : ''}${p.toFixed(1)}%</div></div>
        </div>
        <div class="grid grid-cols-3 gap-1.5">
          <label class="text-[10px] text-slate-500">الكمية<input data-h-qty="${esc(a.id)}|${esc(h.id)}" type="number" step="any" min="0" value="${esc(qty)}" class="w-full rounded-md border border-[#263530] bg-[#0e1412] text-white px-1.5 py-1 text-xs num" /></label>
          <label class="text-[10px] text-slate-500">التكلفة<input data-h-cost="${esc(a.id)}|${esc(h.id)}" type="number" step="0.01" min="0" value="${esc(c)}" class="w-full rounded-md border border-[#263530] bg-[#0e1412] text-white px-1.5 py-1 text-xs num" /></label>
          <label class="text-[10px] text-slate-500">السعر الحالي<input data-h-price="${esc(a.id)}|${esc(h.id)}" type="number" step="0.01" min="0" value="${esc(Number(h.price) || '')}" class="w-full rounded-md border border-[#263530] bg-[#0e1412] text-white px-1.5 py-1 text-xs num" /></label>
        </div>
        <button type="button" data-h-del="${esc(a.id)}|${esc(h.id)}" class="text-[11px] text-slate-400 hover:text-rose-300">حذف السهم</button>
      </div>`;
    }).join('') : '<p class="text-xs text-slate-500 py-3 text-center">ما فيه أسهم مسجلة.</p>';
  }
}

document.getElementById('add-account-form').addEventListener('submit', e => {
  e.preventDefault();
  const name = document.getElementById('acc-name').value.trim(), type = document.getElementById('acc-type').value;
  const opening = Number(document.getElementById('acc-balance').value), digits = document.getElementById('acc-digits').value.replace(/\D/g, '').slice(-4);
  if (!name || !Number.isFinite(opening)) return;
  state.accounts = state.accounts || [];
  const acc = { id: 'acc_' + Date.now().toString(36), name: name.slice(0, 40), type, opening: Math.round(opening * 100) / 100, openingAt: Date.now(), digits: digits.length >= 2 ? digits : null, holdings: [] };
  state.accounts.push(acc);
  // the first bank account takes the cards that are not linked yet
  if (type === 'bank' && state.accounts.filter(a => a.type === 'bank').length === 1) state.cards.forEach(c => { if (!c.accountId) c.accountId = acc.id; });
  saveState(); renderAll(); e.target.reset(); showToast(`أُضيف ${acc.name} برصيد ${money2(acc.opening)}`);
});
// Set the real balance of one or several accounts at once; each restarts from that figure now.
function rebaseAccounts(inputs) {
  const now = Date.now(), done = [];
  for (const input of inputs) {
    const v = Number(input.value);
    if (input.value === '' || !Number.isFinite(v)) continue;
    const a = state.accounts.find(x => x.id === input.dataset.accRebase);
    if (!a) continue;
    a.opening = Math.round(v * 100) / 100; a.openingAt = now;
    done.push(`${a.name} ${money2(a.opening)}`);
  }
  if (!done.length) { showToast('اكتب الرصيد الصحيح أولاً'); return; }
  saveState(); renderAll();
  showToast(done.length === 1 ? `رصيد ${done[0]}` : `تحدّث ${done.length} حسابات: ${done.join(' · ')}`);
}
document.getElementById('btn-rebase-all').addEventListener('click', () => rebaseAccounts([...document.querySelectorAll('[data-acc-rebase]')]));
document.getElementById('accounts-list').addEventListener('input', e => {
  if (!e.target.matches('[data-acc-rebase]')) return;
  const filled = [...document.querySelectorAll('[data-acc-rebase]')].filter(i => i.value !== '').length;
  const btn = document.getElementById('btn-rebase-all');
  btn.classList.toggle('hidden', filled < 2);
  btn.textContent = `حفظ أرصدة ${filled} حسابات مرة وحدة`;
});
document.getElementById('accounts-list').addEventListener('click', e => {
  const rb = e.target.closest('[data-acc-rebase-btn]'), del = e.target.closest('[data-acc-del]');
  if (rb) {
    const input = document.querySelector(`[data-acc-rebase="${CSS.escape(rb.dataset.accRebaseBtn)}"]`);
    if (input.value === '' || !Number.isFinite(Number(input.value))) { showToast('اكتب الرصيد الصحيح أولاً'); return; }
    rebaseAccounts([input]);
  }
  if (del) {
    const a = state.accounts.find(x => x.id === del.dataset.accDel);
    askConfirm('حذف الحساب', `يختفي ${a.name} من المحفظة. العمليات نفسها ما تنحذف.`, () => {
      a.archived = true; state.cards.forEach(c => { if (c.accountId === a.id) c.accountId = null; });
      saveState(); renderAll();
    });
  }
});
document.getElementById('add-holding-form').addEventListener('submit', e => {
  e.preventDefault();
  const a = (state.accounts || []).find(x => x.id === document.getElementById('h-account').value && x.type === 'broker');
  if (!a) { showToast('أضف محفظة أسهم من "الحسابات والمحافظ" أولاً'); return; }
  const symbol = document.getElementById('h-symbol').value.trim().toUpperCase().slice(0, 12);
  const qty = Number(document.getElementById('h-qty').value), avgCost = Number(document.getElementById('h-cost').value);
  if (!symbol || !(qty > 0) || !(avgCost >= 0)) return;
  a.holdings = a.holdings || [];
  a.holdings.push({ id: 'h_' + Date.now().toString(36), symbol, name: document.getElementById('h-name').value.trim().slice(0, 40), qty, avgCost, price: null, priceAt: null });
  saveState(); renderAll(); e.target.reset(); showToast(`أُضيف ${symbol}`);
});
function findHolding(ref) {
  const [aid, hid] = String(ref).split('|');
  const a = (state.accounts || []).find(x => x.id === aid);
  return { a, h: a && (a.holdings || []).find(x => x.id === hid) };
}
document.getElementById('holdings-list').addEventListener('change', e => {
  const t = e.target, ref = t.dataset.hQty || t.dataset.hCost || t.dataset.hPrice; if (!ref) return;
  const { h } = findHolding(ref); if (!h) return;
  const v = Number(t.value); if (!(v >= 0)) return;
  if (t.dataset.hQty) h.qty = v; if (t.dataset.hCost) h.avgCost = v;
  if (t.dataset.hPrice) { h.price = v || null; h.priceAt = v ? todayKey() : null; }
  saveState(); renderAll();
});
document.getElementById('holdings-list').addEventListener('click', e => {
  const b = e.target.closest('[data-h-del]'); if (!b) return;
  const { a, h } = findHolding(b.dataset.hDel); if (!h) return;
  a.holdings = a.holdings.filter(x => x !== h); saveState(); renderAll();
});

// ---------- Advisor team ----------
const ADV_STEPS = [['research', 'الباحث يجمع الأسعار والنتائج والأخبار'], ['analysts', 'المحلل الأساسي والفني ومدير المخاطر يحللون'], ['lead', 'رئيس الفريق يكتب التوصية']];
function advisorInput() {
  const bal = computeBalances(state);
  const accounts = (state.accounts || []).filter(a => !a.archived);
  const m = computeMetrics(computeWindow({ ...state.plan, periodType: 'monthly' }, 0, new Date()));
  return {
    أسلوب_المستثمر: document.getElementById('adv-risk').value,
    سؤال_المستثمر: document.getElementById('adv-question').value.trim() || null,
    المحافظ: accounts.filter(a => a.type === 'broker').map(a => ({ المحفظة: a.name, كاش: bal[a.id].balance,
      الأسهم: (a.holdings || []).map(h => ({ symbol: h.symbol, name: h.name, qty: h.qty, avgCost: h.avgCost, lastKnownPrice: h.price || null })) })),
    الكاش_البنكي: accounts.filter(a => a.type === 'bank').reduce((s, a) => s + bal[a.id].balance, 0),
    المدخرات: accounts.filter(a => a.type === 'savings').reduce((s, a) => s + bal[a.id].balance, 0),
    الميزانية: {
      الراتب_الشهري: state.salary, الادخار_المتوقع_شهرياً: Math.round(m.rawSavings),
      كاش_الطوارئ_الشهري: state.plan.emergencyMonthly, هدف_الطوارئ: state.plan.emergencyGoal,
      مطالبات_مستحقة: state.transactions.filter(t => t.kind === 'claim' && t.status === 'open').map(c => ({ الجهة: c.issuer, المبلغ: c.amount, متأخرة: !!c.overdue })),
      ديون_وأهداف_مفتوحة: state.goals.filter(g => Number(g.paid || 0) < Number(g.target)).map(g => ({ اسم: g.name, الباقي: Number(g.target) - Number(g.paid || 0) })),
    },
  };
}
function renderAdvSteps(done, current, failed) {
  const ol = document.getElementById('adv-steps'); ol.classList.remove('hidden');
  ol.innerHTML = ADV_STEPS.map(([k, label], i) => {
    const st = i < done ? '✓' : i === current ? (failed ? '✗' : '…') : '·';
    const cls = i < done ? 'text-emerald-300' : i === current ? (failed ? 'text-rose-300' : 'text-sky-200') : 'text-slate-500';
    return `<li class="${cls}">${st} ${label}</li>`;
  }).join('');
}
const ACTION_CLS = { 'زيادة': 'bg-emerald-500/20 text-emerald-200', 'شراء': 'bg-emerald-500/20 text-emerald-200', 'احتفاظ': 'bg-sky-500/20 text-sky-200', 'مراقبة': 'bg-slate-500/25 text-slate-200', 'تخفيف': 'bg-amber-500/20 text-amber-200', 'بيع': 'bg-rose-500/20 text-rose-200', 'لا تشتري الآن': 'bg-rose-500/20 text-rose-200' };
function renderAdvResult(result, when) {
  const box = document.getElementById('adv-result'); box.classList.remove('hidden');
  const L = result.lead || {};
  const block = (title, text) => text ? `<details class="rounded-xl bg-[#0e1412] border border-[#1f2b27] p-3"><summary class="cursor-pointer text-xs font-semibold text-slate-200">${title}</summary><p class="mt-2 text-xs text-slate-300 chat-text">${esc(text)}</p></details>` : '';
  box.innerHTML = `
    ${when ? `<div class="text-[11px] text-slate-500 num">${esc(when)}</div>` : ''}
    ${L.summary ? `<p class="text-sm text-white chat-text">${esc(L.summary)}</p>` : ''}
    ${(L.priorities || []).length ? `<div class="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3"><div class="text-xs font-bold text-amber-200 mb-1">الأولويات</div><ol class="list-decimal list-inside text-xs text-slate-200 space-y-1">${L.priorities.map(p => `<li>${esc(p)}</li>`).join('')}</ol></div>` : ''}
    <div class="space-y-2">${(L.recommendations || []).map(r => `
      <div class="surface-soft rounded-xl p-3 space-y-1">
        <div class="flex items-center justify-between gap-2"><span class="text-sm font-bold text-white"><span class="num">${esc(r.symbol)}</span> ${esc(r.name || '')}</span>
          <span class="px-2 py-0.5 rounded-lg text-xs font-bold ${ACTION_CLS[r.action] || 'bg-white/10 text-white'}">${esc(r.action)}</span></div>
        <p class="text-xs text-slate-300 chat-text">${esc(r.reason)}</p>
        <div class="text-[11px] text-slate-500">الثقة: ${esc(r.confidence)}</div>
      </div>`).join('')}</div>
    ${block('تقرير الباحث', result.research)}
    ${block('المحلل الأساسي', result.analysts?.fundamental)}
    ${block('المحلل الفني', result.analysts?.technical)}
    ${block('مدير المخاطر والميزانية', result.analysts?.risk)}
    ${L.disclaimer ? `<p class="text-[11px] text-slate-500 leading-relaxed">${esc(L.disclaimer)}</p>` : ''}`;
}
function applyAdvisorPrices(lead) {
  let n = 0;
  for (const p of lead?.prices || []) {
    const price = Number(p.price); if (!(price > 0)) continue;
    for (const a of state.accounts || []) for (const h of a.holdings || []) {
      if (String(h.symbol).toUpperCase() === String(p.symbol).toUpperCase()) { h.price = price; h.priceAt = p.asOf || todayKey(); n++; }
    }
  }
  if (n) { saveState(); renderAll(); }
  return n;
}
let advBusy = false;
document.getElementById('btn-advisor').addEventListener('click', async () => {
  if (advBusy) return;
  await hostReady;
  if (!HOST.owner) { showToast('اربط هذا الجهاز أولاً من تبويب ربط البنك'); return; }
  const input = advisorInput();
  if (!input.المحافظ.some(p => p.الأسهم.length) && !input.سؤال_المستثمر) { showToast('أضف أسهمك أو اكتب سؤالك عن سهم معيّن'); return; }
  advBusy = true; const btn = document.getElementById('btn-advisor'); btn.disabled = true;
  document.getElementById('adv-result').classList.add('hidden');
  const fail = (step, msg) => { renderAdvSteps(step, step, true); showToast(msg); };
  try {
    let r = await api('/api/advisor', { method: 'POST', json: { action: 'start', input } });
    let j = await r.json().catch(() => ({}));
    if (!r.ok) { fail(0, j.message || (j.error === 'daily_cap' ? 'وصلت حد التحليلات اليوم' : 'تعذر بدء التحليل')); return; }
    const id = j.id; let result = {};
    for (let i = 0; i < ADV_STEPS.length; i++) {
      renderAdvSteps(i, i, false);
      r = await api('/api/advisor', { method: 'POST', json: { action: ADV_STEPS[i][0], id } });
      j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const e = String(j.error || '');
        fail(i, e === 'gateway_inactive' ? 'خدمة الذكاء الاصطناعي غير مفعّلة في Netlify'
          : e === 'rate_limited' || e.startsWith('upstream') || /connection/i.test(e) ? 'خدمة الذكاء الاصطناعي ما ترد. غالباً خلص رصيد Netlify الشهري أو تجاوزت حد الدقيقة. جرّب بعد شوي.'
          : 'تعذر إكمال التحليل، جرّب مرة ثانية');
        return;
      }
      result = { ...result, ...j };
    }
    renderAdvSteps(3, -1, false);
    renderAdvResult(result, '');
    const n = applyAdvisorPrices(result.lead);
    if (n) showToast(`تم تحديث أسعار ${n} سهم من التحليل`);
    loadAdvHistory();
  } catch (e) { showToast('انقطع الاتصال أثناء التحليل'); }
  finally { advBusy = false; btn.disabled = false; }
});
async function loadAdvHistory() {
  if (!HOST.owner) return;
  try {
    const j = await (await api('/api/advisor')).json();
    document.getElementById('adv-history').innerHTML = (j.runs || []).map(r => `<button type="button" data-adv-id="${esc(r.id)}" class="w-full text-right surface-soft rounded-lg px-3 py-2 text-xs flex justify-between gap-2"><span class="num">${esc(new Date(r.created_at).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }))}</span><span class="${r.status === 'done' ? 'text-emerald-300' : 'text-slate-400'}">${r.status === 'done' ? 'مكتمل' : r.status === 'error' ? 'تعذر' : 'غير مكتمل'}</span></button>`).join('') || '<p class="text-slate-500">ما فيه تحليلات سابقة.</p>';
  } catch (e) {}
}
document.getElementById('adv-history').addEventListener('click', async e => {
  const b = e.target.closest('[data-adv-id]'); if (!b) return;
  try { const j = await (await api('/api/advisor?id=' + encodeURIComponent(b.dataset.advId))).json(); renderAdvResult(j.result || {}, new Date(j.created_at).toLocaleString('ar-SA-u-nu-latn')); } catch (err) {}
});

// ---------- Paste buttons ----------
document.querySelectorAll('[data-paste]').forEach(btn => btn.addEventListener('click', async () => {
  const el = document.getElementById(btn.dataset.paste);
  try {
    const text = await navigator.clipboard.readText();
    if (!text) { showToast('الحافظة فاضية'); return; }
    el.value = el.tagName === 'TEXTAREA' && el.value.trim() ? el.value.trim() + '\n\n' + text : text.trim();
    el.dispatchEvent(new Event('input'));
  } catch (e) {
    el.focus();
    showToast('اضغط مطولاً داخل الخانة واختر «لصق»');
  }
}));

// ---------- Siri / Apple Intelligence ----------
const siriUrl = (token, action, apply) => `${location.origin}/api/siri/${token}/${action}${apply ? '?apply=1' : ''}`;
function messagePrompt() {
  const cats = Object.keys(state.categoryBudgets).join(', ');
  return `Read this bank SMS or payment notification from Saudi Arabia and reply with JSON only, no other text:
{"kind":"out|in|transfer","amount":<number in SAR>,"merchant":"<short shop or sender name>","category":"<one of: ${cats}, in_salary, in_transfer, in_refund, in_other>","date":"<YYYY-MM-DD or null>"}
Use kind "transfer" for moves between the user's own accounts or credit card payments, "in" for money received.
If it is not a completed transaction (verification code, advert, declined payment, balance only), reply {"skip":true}.
Message:
`;
}
function renderSiri() {
  const token = ls.get('budget_siri_token');
  document.getElementById('btn-siri-setup').classList.toggle('hidden', !!token);
  document.getElementById('siri-ready').classList.toggle('hidden', !token);
  if (!token) return;
  document.getElementById('siri-url-summary').textContent = siriUrl(token, 'summary');
  document.getElementById('siri-url-preview').textContent = siriUrl(token, 'budgets');
  document.getElementById('siri-url-apply').textContent = siriUrl(token, 'budgets', true);
  document.getElementById('siri-msg-prompt').textContent = messagePrompt();
}
async function newSiriToken() {
  const r = await api('/api/setup', { method: 'POST', json: { action: 'siri-token' } }).catch(() => null);
  if (!r || !r.ok) { showToast('تعذر تجهيز روابط Siri'); return; }
  ls.set('budget_siri_token', (await r.json()).token);
  renderSiri(); showToast('روابط Siri جاهزة');
}
document.getElementById('btn-siri-setup').addEventListener('click', newSiriToken);
document.getElementById('btn-siri-new').addEventListener('click', () => askConfirm('روابط Siri جديدة', 'الروابط القديمة تتوقف، ولازم تحدّثها داخل الاختصار.', newSiriToken));

// ---------- Transaction editor ----------
let editingTxId = null;
function fillEditCategories(kind, current) {
  const sel = document.getElementById('te-category');
  const entries = kind === 'in' ? Object.entries(INCOME_CATS) : outCategoryEntries();
  sel.innerHTML = entries.map(([k, l]) => `<option value="${esc(k)}">${esc(l)}</option>`).join('');
  if (entries.some(([k]) => k === current)) sel.value = current;
  document.getElementById('te-cat-wrap').classList.toggle('hidden', kind === 'transfer');
  document.getElementById('te-bucket-wrap').classList.toggle('hidden', kind !== 'out');
  document.getElementById('te-to-wrap').classList.toggle('hidden', kind !== 'transfer');
  document.getElementById('te-remember-wrap').classList.toggle('hidden', kind !== 'out');
}
function openTxEditor(id) {
  const t = state.transactions.find(x => x.id === id);
  if (!t) return;
  editingTxId = id;
  document.getElementById('te-kind').value = t.kind;
  document.getElementById('te-amount').value = t.amount;
  document.getElementById('te-date').value = t.date;
  document.getElementById('te-merchant').value = t.merchant;
  document.getElementById('te-bucket').innerHTML = Object.entries(BUCKET_META).map(([k, b]) => `<option value="${k}">${b.label}</option>`).join('');
  document.getElementById('te-bucket').value = t.bucket || 'daily';
  document.getElementById('te-card').innerHTML = state.cards.map(c => `<option value="${esc(c.id)}">${esc(c.name)} (*${esc(c.digits)})</option>`).join('');
  if (t.cardId) document.getElementById('te-card').value = t.cardId;
  document.getElementById('te-account').innerHTML = accountOptions(accountOf(t, state), (state.accounts || []).length ? '' : 'أضف حساباتك من تبويب المحفظة');
  document.getElementById('te-to').innerHTML = accountOptions(t.kind === 'transfer' ? transferSides(t, state)[1] : null, 'ليس من حساباتي');
  if (t.kind === 'transfer' && t.invest === 'from') document.getElementById('te-account').value = transferSides(t, state)[0] || '';
  fillEditCategories(t.kind, t.category);
  const curB = budgetOfTx(t, state);
  const liveB = (state.budgets || []).filter(b => !b.archived || b.id === curB);
  document.getElementById('te-budget-wrap').classList.toggle('hidden', !liveB.length);
  document.getElementById('te-budget').innerHTML = `<option value="">الميزانية العامة</option>` + liveB.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('');
  document.getElementById('te-budget').value = budgetOfTx(t, state) || '';
  document.getElementById('te-remember').checked = false;
  document.getElementById('te-refund').checked = !!(t.refundWait && !t.refundedBy);
  document.getElementById('te-split-form').classList.add('hidden'); document.getElementById('te-split-amt').value = '';
  document.getElementById('te-remember-name').textContent = t.merchantRaw || t.merchant;
  const m = document.getElementById('tx-editor'); m.classList.remove('hidden'); m.classList.add('flex');
  document.getElementById('te-amount').focus();
}
function closeTxEditor() { const m = document.getElementById('tx-editor'); m.classList.add('hidden'); m.classList.remove('flex'); editingTxId = null; }
document.getElementById('te-kind').addEventListener('change', e => fillEditCategories(e.target.value, null));
document.getElementById('te-cancel').addEventListener('click', closeTxEditor);
document.getElementById('tx-editor-form').addEventListener('submit', e => {
  e.preventDefault();
  const i = state.transactions.findIndex(x => x.id === editingTxId);
  if (i < 0) { closeTxEditor(); return; }
  const old = state.transactions[i];
  const amountChanged = Number(document.getElementById('te-amount').value) !== old.amount;
  const base = normalizeTx({
    kind: document.getElementById('te-kind').value, amount: document.getElementById('te-amount').value,
    date: document.getElementById('te-date').value, merchant: document.getElementById('te-merchant').value,
    bucket: document.getElementById('te-bucket').value, category: document.getElementById('te-category').value,
    cardId: document.getElementById('te-card').value, hour: old.hour ?? null,
    currency: amountChanged ? 'SAR' : old.currency, originalAmount: amountChanged ? null : old.originalAmount, fxApprox: amountChanged ? false : old.fxApprox,
  });
  if (!base) { showToast('اكتب مبلغاً صحيحاً'); return; }
  if (old.period && old.hour == null) base.period = old.period;
  base.accountId = document.getElementById('te-account').value || null;
  if (base.kind === 'transfer') { base.toAccountId = document.getElementById('te-to').value || null; base.invest = null; }
  state.transactions[i] = { ...old, ...base };
  if (!document.getElementById('te-budget-wrap').classList.contains('hidden')) {
    const nb = document.getElementById('te-budget').value;
    if (nb !== (budgetOfTx(old, state) || '')) state.transactions[i].budgetId = nb;
  }
  if (base.category !== old.category) delete state.transactions[i].needsCategory;
  if (document.getElementById('te-refund').checked !== !!(old.refundWait && !old.refundedBy)) {
    if (document.getElementById('te-refund').checked) { state.transactions[i].refundWait = true; delete state.transactions[i].refundedBy; } else delete state.transactions[i].refundWait;
  }
  saveState({ tx: [old.id] });
  let renamed = 0;
  if (document.getElementById('te-remember').checked && base.kind === 'out') {
    // remember under what the bank writes (raw and recognised name), so the next message from the same
    // shop gets the user's own name, bucket and category
    const rule = { bucket: base.bucket, category: base.category, name: base.merchant };
    const keys = new Set([old.merchantRaw, old.merchant, base.merchant].filter(isShopKey).map(normMerchant).filter(Boolean));
    state.merchantRules = { ...(state.merchantRules || {}) };
    keys.forEach(k => { state.merchantRules[k] = rule; });
    // earlier purchases from the same shop take the new name too
    const changed = [];
    state.transactions.forEach(t => {
      if (t.id === old.id || t.kind !== 'out' || t.merchant === base.merchant) return;
      if (keys.has(normMerchant(t.merchantRaw)) || keys.has(normMerchant(t.merchant))) {
        if (!t.merchantRaw) t.merchantRaw = t.merchant;
        t.merchant = base.merchant; t.updatedAt = Date.now(); changed.push(t.id);
      }
    });
    renamed = changed.length;
    if (changed.length) saveState({ tx: changed });
    if (!state.transactions[i].merchantRaw && old.merchant !== base.merchant) state.transactions[i].merchantRaw = old.merchantRaw || old.merchant;
    saveState();
  }
  closeTxEditor(); renderAll(); showToast(renamed ? `تم الحفظ، وتغيّر الاسم في ${renamed} عمليات سابقة` : 'تم حفظ التعديل');
});

// ---------- Cards, categories, exchange rates ----------
function renderEditors() {
  const cardsBox = document.getElementById('cards-editor');
  if (document.activeElement && cardsBox.contains(document.activeElement)) return renderCatEditor();
  cardsBox.innerHTML = state.cards.map(c => `
    <div class="grid grid-cols-[1fr_4.5rem_5.5rem_auto] gap-1.5 items-center">
      ${(state.accounts || []).some(a => !a.archived) ? `<select data-card-account="${esc(c.id)}" aria-label="حساب البطاقة" class="col-span-4 rounded-lg border border-[#263530] bg-[#0e1412] text-slate-300 px-2 py-1 text-[11px] order-last">${accountOptions(c.accountId, 'بدون حساب')}</select>` : ''}
      <input data-card-name="${esc(c.id)}" value="${esc(c.name)}" aria-label="اسم البطاقة" class="min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1.5 text-xs" />
      <input data-card-digits="${esc(c.id)}" value="${esc(c.digits)}" inputmode="numeric" maxlength="4" aria-label="آخر 4 أرقام" class="min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1.5 text-xs num ltr-input" />
      <input data-card-limit="${esc(c.id)}" value="${esc(c.limit)}" type="number" min="0" step="50" aria-label="الحد الشهري" class="min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1.5 text-xs num" />
      <input data-card-holder="${esc(c.id)}" value="${esc(c.holder || '')}" maxlength="30" placeholder="مع مين البطاقة؟ (فاضي = أنا)" aria-label="المسؤول عن البطاقة" class="col-span-4 order-last min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-amber-100 px-2 py-1 text-[11px]" />
      <button type="button" data-card-del="${esc(c.id)}" class="p-1 rounded-lg text-slate-500 hover:text-rose-400" aria-label="حذف البطاقة"><i data-lucide="x" class="w-4 h-4"></i></button>
    </div>`).join('');
  renderCatEditor();
}
function renderRules() {
  const box = document.getElementById('rules-list');
  const rules = Object.entries(state.merchantRules || {});
  box.innerHTML = rules.length ? rules.map(([k, r]) => `<div class="flex items-center justify-between gap-2 text-xs surface-soft rounded-lg px-2.5 py-1.5">
      <span class="min-w-0 truncate"><strong class="text-white">${esc(r.name || k)}</strong> ← ${esc(BUCKET_META[r.bucket]?.label || '')} · ${esc(catLabel(r.category))}</span>
      <span class="flex gap-2 shrink-0"><button type="button" data-rename="rule:${esc(k)}" class="text-slate-300 hover:text-white">تعديل</button><button type="button" data-rule-del="${esc(k)}" class="text-slate-400 hover:text-rose-300">حذف</button></span></div>`).join('')
    : '<p class="text-xs text-slate-500">ما فيه قواعد. لما تعدّل عملية، علّم «تذكّر هذا المحل».</p>';
}
function renderCatEditor() {
  renderRules();
  const catBox = document.getElementById('cats-editor');
  if (!(document.activeElement && catBox.contains(document.activeElement))) {
    catBox.innerHTML = Object.entries(state.categoryBudgets).map(([k, c]) => `
      <div class="grid grid-cols-[1fr_5.5rem_auto] gap-1.5 items-center">
        <input data-cat-label="${esc(k)}" value="${esc(c.label)}" aria-label="اسم الفئة" class="min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1.5 text-xs" />
        <input data-cat-limit="${esc(k)}" value="${esc(c.limit)}" type="number" min="0" step="50" aria-label="الحد الشهري" class="min-w-0 rounded-lg border border-[#263530] bg-[#0e1412] text-white px-2 py-1.5 text-xs num" />
        ${k === 'other' ? '<span class="w-6"></span>' : `<button type="button" data-cat-del="${esc(k)}" class="p-1 rounded-lg text-slate-500 hover:text-rose-400" aria-label="حذف الفئة"><i data-lucide="x" class="w-4 h-4"></i></button>`}
      </div>`).join('');
  }
  const fxBox = document.getElementById('fx-editor');
  if (!(document.activeElement && fxBox.contains(document.activeElement))) {
    fxBox.innerHTML = Object.entries(state.fx || DEFAULT_FX).map(([code, rate]) => `
      <label class="flex items-center justify-between gap-1.5 rounded-lg bg-[#0e1412] border border-[#263530] px-2 py-1 text-xs">
        <span class="num text-slate-300">${esc(code)}</span>
        <input data-fx="${esc(code)}" value="${esc(rate)}" type="number" min="0" step="0.001" class="w-16 bg-transparent text-white num text-left focus:outline-none" aria-label="سعر ${esc(code)} بالريال" />
      </label>`).join('');
  }
}
document.getElementById('cards-editor').addEventListener('change', e => {
  const t = e.target, id = t.dataset.cardName || t.dataset.cardDigits || t.dataset.cardLimit || t.dataset.cardAccount || t.dataset.cardHolder;
  const c = state.cards.find(x => x.id === id); if (!c) return;
  if (t.dataset.cardName) c.name = t.value.trim().slice(0, 40) || c.name;
  if (t.dataset.cardDigits) { const d = t.value.replace(/\D/g, '').slice(-4); if (d.length === 4) c.digits = d; else t.value = c.digits; }
  if (t.dataset.cardLimit) c.limit = Math.max(0, Number(t.value) || 0);
  if (t.dataset.cardAccount !== undefined) c.accountId = t.value || null;
  if (t.dataset.cardHolder !== undefined) { c.holder = t.value.trim().slice(0, 30) || null; if (c.holder) showToast(`مصاريف بطاقة ${c.name} صارت باسم ${c.holder}، وما تنحسب من ميزانيتك`); }
  saveState(); renderAll();
});
document.getElementById('cards-editor').addEventListener('click', e => {
  const b = e.target.closest('[data-card-del]'); if (!b) return;
  if (state.cards.length <= 1) { showToast('خلّ بطاقة وحدة على الأقل'); return; }
  state.cards = state.cards.filter(c => c.id !== b.dataset.cardDel); saveState(); renderAll();
});
document.getElementById('btn-add-card').addEventListener('click', () => {
  state.cards.push({ id: 'c_' + Date.now().toString(36), name: 'بطاقة جديدة', digits: '0000', limit: 1000 }); saveState(); renderAll();
});
document.getElementById('cats-editor').addEventListener('change', e => {
  const t = e.target, k = t.dataset.catLabel || t.dataset.catLimit;
  const c = state.categoryBudgets[k]; if (!c) return;
  if (t.dataset.catLabel) c.label = t.value.trim().slice(0, 30) || c.label;
  if (t.dataset.catLimit) c.limit = Math.max(0, Number(t.value) || 0);
  saveState(); renderAll();
});
document.getElementById('cats-editor').addEventListener('click', e => {
  const b = e.target.closest('[data-cat-del]'); if (!b) return;
  const k = b.dataset.catDel, n = state.transactions.filter(t => t.category === k).length;
  askConfirm('حذف الفئة', n ? `${n} عملية في هذه الفئة تنتقل إلى "أخرى".` : 'تنحذف الفئة من الميزانية.', () => {
    const moved = state.transactions.filter(t => t.category === k);
    moved.forEach(t => { t.category = 'other'; });
    delete state.categoryBudgets[k];
    if (moved.length) saveState({ tx: moved.map(t => t.id) });
    saveState(); renderAll();
  });
});
document.getElementById('rules-list').addEventListener('click', e => {
  const b = e.target.closest('[data-rule-del]'); if (!b) return;
  const r = { ...(state.merchantRules || {}) }; delete r[b.dataset.ruleDel]; state.merchantRules = r; saveState(); renderAll();
});
document.getElementById('btn-add-cat').addEventListener('click', () => {
  state.categoryBudgets['cat_' + Date.now().toString(36)] = { label: 'فئة جديدة', limit: 300 }; saveState(); renderAll();
});
document.getElementById('fx-editor').addEventListener('change', e => {
  const code = e.target.dataset.fx; if (!code) return;
  const v = Number(e.target.value); if (v > 0) { state.fx = { ...(state.fx || DEFAULT_FX), [code]: v }; saveState(); }
});
document.getElementById('obligations-list').addEventListener('change', e => {
  const t = e.target.closest('[data-ob-amount]'); if (!t) return;
  const ob = state.obligations.find(o => o.id === t.dataset.obAmount); const v = Number(t.value);
  if (ob && v > 0) { ob.amount = Math.round(v * 100) / 100; saveState(); renderAll(); }
});
document.getElementById('goals-list').addEventListener('change', e => {
  const t = e.target.closest('[data-goal-target]'); if (!t) return;
  const g = state.goals.find(x => x.id === t.dataset.goalTarget); const v = Number(t.value);
  if (g && v > 0) { g.target = v; g.paid = Math.min(Number(g.paid || 0), v); saveState(); renderAll(); }
});


let chatHistory = [];
let chatBusy = false;

function buildContext() {
  const w = getWindow();
  const m = computeMetrics(w);
  const r = v => Math.round(v);
  const catRows = Object.entries(state.categoryBudgets).map(([k, c]) => ({ فئة: c.label, صرف: r(m.spentByCategory[k] || 0), حد_الفترة: r(c.limit * m.M) }));
  const bucketRows = Object.entries(BUCKET_META).map(([k, b]) => ({ صندوق: b.label, صرف: r(m.spentByBucket[k] || 0) }));
  const tx = m.txs.slice(0, 80).map(t => ({ تاريخ: t.date, نوع: t.kind === 'in' ? 'إيداع' : t.kind === 'transfer' ? 'تحويل بين حساباته (ليس صرفاً)' : 'سحب', مبلغ: t.amount, محل: t.merchant, فئة: t.kind === 'in' ? INCOME_CATS[t.category] : t.kind === 'transfer' ? null : state.categoryBudgets[t.category]?.label, صندوق: t.kind === 'out' ? BUCKET_META[t.bucket]?.label : null, وقت: t.period }));
  return {
    اليوم: todayKey(),
    الفترة: { النوع: PERIOD_LABELS[w.type], من: w.startKey, إلى: w.endKey, عدد_الأيام: w.days, الأيام_المتبقية: w.daysLeft, الحالة: w.status },
    الدخل: { الراتب_الشهري: state.salary, راتب_الفترة_المخطط: r(m.plannedSalary), إيداعات_راتب_مسجلة: r(m.salaryDeposits), إيداعات_أخرى: r(m.otherDeposits), دخل_إضافي: r(m.extraIncomeTotal), إجمالي_دخل_الفترة: r(m.effectiveIncome) },
    الالتزامات: { ثابتة_للفترة: r(m.fixedTotal), مؤقتة_للفترة: r(m.tempTotal), البنود: state.obligations.map(o => ({ اسم: o.name, شهري: o.amount, مسدد: !!o.paid })), مؤقتة: state.tempObligations.map(t => ({ اسم: t.name, مبلغ: t.amount, أشهر_متبقية: t.monthsLeft })) },
    الخطة: { حد_يومي: state.plan.dailyLimit, أسبوعي: state.plan.weeklyLimit, مشتريات_شهري: state.plan.shoppingMonthly, سيارة_شهري: state.plan.carMonthly, مناسبات_شهري: state.plan.occasionsMonthly, طوارئ_شهري: state.plan.emergencyMonthly, هدف_الطوارئ: state.plan.emergencyGoal },
    الأرقام: { مصروف_الفترة: r(m.totalSpent), ميزانية_الصرف_التشغيلي: r(m.spendable), المتبقي_منها: r(m.remOperational), معدل_الصرف_اليومي: r(m.avgDailyActual), يوصل_لنهاية_الفترة: m.reaches, الادخار_المتوقع: r(m.rawSavings), مصروف_اليوم_من_اليومي: r(m.todayDailySpent), الفائض_اليومي_المتراكم: r(computeDailySurplus({ ...state, transactions: generalTransactions(state) }, new Date()).balance), شرح_الفائض: 'ما يتبقى من حد اليومي كل يوم يترحل تلقائياً ويغطي أي تجاوز في اليومي أو الأسبوعي' },
    الفئات: catRows, الصناديق: bucketRows,
    الديون_والأهداف: state.goals.map(g => ({ اسم: g.name, المستهدف: g.target, المسدد: g.paid || 0 })),
    الحسابات: (() => { const b = computeBalances(state); return (state.accounts || []).filter(a => !a.archived).map(a => ({ الاسم: a.name, النوع: ACCOUNT_TYPES[a.type], الرصيد: b[a.id].balance, قيمة_الأسهم: b[a.id].holdingsValue })); })(),
    مطالبات_مستحقة_غير_مسددة: state.transactions.filter(t => t.kind === 'claim' && t.status === 'open').map(c => ({ الجهة: c.issuer, المبلغ: c.amount, يستحق: c.dueDate, متأخرة: !!c.overdue })),
    العمليات: tx
  };
}
function systemPrompt() {
  return `أنت "مساعد الميزانية" داخل تطبيق ميزانيتي الذكية لمستخدم في السعودية. العملة ريال سعودي (ر.س).
- أجب بالعربية بلهجة سعودية بسيطة، باختصار (حتى 8 أسطر) إلا إذا طُلب تفصيل.
- اعتمد فقط على البيانات التالية ولا تخترع أرقاماً. إذا نقصت معلومة قلها واقترح كيف تُسجَّل.
- أعطِ خطوات عملية بالأرقام (كم يوفر، من أي فئة، خلال كم يوم).
- لا تستخدم جداول Markdown ولا عناوين؛ استخدم أسطر قصيرة أو نقاط بشرطة.
- لا تقدّم نصائح استثمارية محددة (أسهم بعينها).
بيانات المستخدم للفترة المعروضة (JSON):
${JSON.stringify(buildContext())}`;
}
function chatBubble(role, text) {
  const wrap = document.createElement('div');
  wrap.className = role === 'user' ? 'flex justify-start' : 'flex justify-end';
  const b = document.createElement('div');
  b.className = role === 'user'
    ? 'max-w-[85%] rounded-2xl rounded-tr-sm bg-emerald-500/15 border border-emerald-500/25 px-3.5 py-2.5 text-sm text-white chat-text'
    : 'max-w-[92%] rounded-2xl rounded-tl-sm bg-[#19221f] border border-[#24332e] px-3.5 py-2.5 text-sm text-slate-100 chat-text';
  b.textContent = text;
  wrap.appendChild(b);
  return { wrap, b };
}
function renderChatEmpty() {
  const log = document.getElementById('chat-log');
  log.textContent = '';
  const p = document.createElement('div');
  p.className = 'rounded-xl bg-[#0e1412] border border-dashed border-[#263530] p-4 text-xs text-slate-400 leading-relaxed';
  p.textContent = 'اسألني عن ميزانيتك: هل بتوصل لنهاية الفترة، وين تتسرب فلوسك، تقدر تشتري شي معيّن، أو خطة لسداد الديون. أقرأ أرقام الفترة اللي مختارها فوق.';
  log.appendChild(p);
}
async function askAssistant(question) {
  question = String(question || '').trim();
  if (!question || chatBusy) return;
  switchTab('assistant');
  const sample = await getSample();
  const unav = document.getElementById('assistant-unavailable');
  if (!sample) {
    unav.textContent = 'المساعد يحتاج ربط هذا الجهاز أولاً: تبويب ربط البنك ← تجهيز الربط.';
    unav.classList.remove('hidden');
    return;
  }
  unav.classList.add('hidden');
  const log = document.getElementById('chat-log');
  if (!chatHistory.length) log.textContent = '';
  log.appendChild(chatBubble('user', question).wrap);
  const { wrap, b } = chatBubble('assistant', '');
  b.innerHTML = '<span class="typing" aria-label="يكتب"><span></span><span></span><span></span></span>';
  log.appendChild(wrap);
  log.scrollTop = log.scrollHeight;
  chatBusy = true;
  document.getElementById('chat-send').disabled = true;
  const turns = chatHistory.slice(-8);
  const messages = [];
  const first = turns.length ? turns[0] : null;
  if (first) {
    messages.push({ role: 'user', content: systemPrompt() + '\n\nسؤال المستخدم:\n' + first.content });
    turns.slice(1).forEach(t => messages.push({ role: t.role, content: t.content }));
    if (messages[messages.length - 1].role === 'user') messages.push({ role: 'assistant', content: '…' });
    messages.push({ role: 'user', content: question });
  } else {
    messages.push({ role: 'user', content: systemPrompt() + '\n\nسؤال المستخدم:\n' + question });
  }
  // keep alternating roles
  if (messages.length > 1 && messages[0].role === 'user' && messages[1].role === 'user') messages.splice(1, 0, { role: 'assistant', content: '…' });
  try {
    const res = await sample(messages, { cache: false, onText: ({ text }) => { b.textContent = text; log.scrollTop = log.scrollHeight; } });
    b.textContent = res.text || 'ما وصلني رد. جرّب مرة ثانية.';
    chatHistory.push({ role: 'user', content: question }, { role: 'assistant', content: res.text || '' });
  } catch (err) {
    const code = err && err.code;
    b.textContent = code === 'gateway_inactive' ? 'المساعد يحتاج تفعيل الذكاء الاصطناعي في حساب Netlify (خطة بالرصيد). باقي التطبيق يشتغل عادي.'
      : code === 'not_granted' ? 'ما أُعطي المساعد إذن التشغيل. تقدر تفعّله من صلاحيات الصفحة أو من تبويب ربط البنك.'
      : code === 'rate_limited' ? 'وصلت حد الاستخدام مؤقتاً. جرّب بعد شوي.'
      : (err && err.text) ? err.text : 'صار خطأ أثناء الرد. جرّب مرة ثانية.';
  } finally {
    chatBusy = false;
    document.getElementById('chat-send').disabled = false;
  }
}

async function aiParse({ text, images, pendingId }) {
  const sample = await getSample();
  if (!sample) { setParseStatus('المساعد غير متاح هنا. استخدم "تحليل الرسائل".', 'err'); return; }
  const cats = Object.entries(state.categoryBudgets).map(([k, c]) => `${k}=${c.label}`).join('، ');
  const prompt = `استخرج العمليات البنكية (سحب أو إيداع) من ${images ? 'صور إشعارات/رسائل البنك المرفقة' : 'رسائل البنك التالية'}. تاريخ اليوم ${todayKey()}.
تجاهل رسائل رموز التحقق (OTP) والإعلانات والرصيد فقط.
أعد JSON فقط بهذا الشكل:
{"items":[{"kind":"out أو in أو transfer (تحويل بين حسابات المستخدم نفسه أو سداد بطاقته الائتمانية)","amount":رقم,"merchant":"اسم التاجر أو المرسل باختصار","category":"واحد من: ${Object.keys(state.categoryBudgets).join(', ')} للسحب، أو in_salary, in_transfer, in_refund, in_other للإيداع","date":"YYYY-MM-DD أو null","hour":رقم 0-23 أو null,"card_last4":"آخر 4 أرقام أو null"}]}
معاني الفئات: ${cats}.
${text ? 'الرسائل:\n<<<\n' + text.slice(0, 12000) + '\n>>>' : ''}`;
  setParseStatus('المساعد يقرأ الرسائل…');
  try {
    const opts = { modelTier: 'quick', cache: false };
    if (images) opts.images = images;
    const out = await sample.json(prompt, opts);
    const items = (out && Array.isArray(out.items) ? out.items : []).map(it => {
      const kind = ['in', 'out', 'transfer'].includes(it.kind) ? it.kind : 'out';
      const amount = Number(String(it.amount).replace(/,/g, ''));
      if (!(amount > 0)) return null;
      let cardId = state.cards[0]?.id;
      if (it.card_last4) { const f = state.cards.find(c => c.digits === String(it.card_last4).slice(-4)); if (f) cardId = f.id; }
      const merchant = String(it.merchant || (kind === 'in' ? 'إيداع' : 'عملية بنكية')).slice(0, 40);
      const category = kind === 'in' ? (INCOME_CATS[it.category] ? it.category : 'in_other') : (state.categoryBudgets[it.category] ? it.category : detectCategory(merchant));
      let bucket = 'daily';
      if (category === 'car') bucket = 'car'; else if (category === 'shopping' || category === 'bnpl') bucket = 'shopping'; else if (amount >= 120) bucket = 'weekly';
      const date = /^\d{4}-\d{2}-\d{2}$/.test(it.date || '') ? it.date : todayKey();
      return { kind, amount, merchant, category: kind === 'transfer' ? 'transfer' : category, bucket: kind === 'out' ? bucket : null, cardId, date, hour: Number.isInteger(it.hour) ? it.hour : null };
    }).filter(Boolean);
    if (!items.length) { setParseStatus('المساعد ما لقى عمليات سحب أو إيداع في المدخل.', 'err'); return; }
    setParseStatus(`لقيت ${items.length} عملية. راجعها واعتمدها.`);
    setPending(pendingId ? items.map(x => ({ ...x, pendingId })) : items, 'ai');
    switchTab('sms');
  } catch (err) {
    const code = err && err.code;
    setParseStatus(code === 'not_granted' ? 'ما أُعطي المساعد إذن التشغيل.' : code === 'rate_limited' ? 'وصلت حد الاستخدام مؤقتاً، جرّب بعد شوي.' : 'تعذر التحليل بالمساعد. جرّب "تحليل الرسائل".', 'err');
  }
}

// ---------- Tabs ----------
const TABS = ['dashboard', 'sms', 'cats', 'assistant', 'wallet', 'insights', 'goals', 'plan', 'bank'];
function switchTab(name) {
  TABS.forEach(t => document.getElementById('view-' + t).classList.toggle('hidden', t !== name));
  document.querySelectorAll('.tab-btn').forEach(btn => {
    const a = btn.dataset.tab === name;
    btn.classList.toggle('active', a); btn.classList.toggle('text-slate-300', !a);
  });
  placePeriodBar(name);
  const navTab = ['dashboard', 'sms', 'cats', 'wallet'].includes(name) ? name : 'more';
  document.querySelectorAll('#lux-nav [data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === navTab));
}
document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
document.getElementById('btn-quick-log-shortcut').addEventListener('click', () => switchTab('sms'));
document.getElementById('btn-dismiss-guard').addEventListener('click', () => document.getElementById('guard-banner').classList.add('hidden'));

// Period controls
document.querySelectorAll('.period-btn').forEach(btn => btn.addEventListener('click', () => {
  const t = btn.dataset.period;
  if (t === 'custom' && !state.plan.customStart) {
    const w = getWindow(0);
    state.plan.customStart = w.startKey; state.plan.customEnd = w.endKey;
  }
  state.plan.periodType = t; periodOffset = 0; saveState(); renderAll();
}));
document.getElementById('period-prev').addEventListener('click', () => { periodOffset--; renderAll(); });
document.getElementById('period-next').addEventListener('click', () => { periodOffset++; renderAll(); });
document.getElementById('period-today').addEventListener('click', () => { periodOffset = 0; renderAll(); });
['custom-start', 'custom-end'].forEach(id => document.getElementById(id).addEventListener('change', () => {
  const s = document.getElementById('custom-start').value, e = document.getElementById('custom-end').value;
  if (s) state.plan.customStart = s; if (e) state.plan.customEnd = e;
  saveState(); renderAll();
}));

document.querySelectorAll('.rec-btn').forEach(btn => btn.addEventListener('click', () => { state.plan.recoveryDays = Number(btn.dataset.recoveryDays); saveState(); renderAll(); }));

// SMS input
const smsInput = document.getElementById('sms-input');
document.querySelectorAll('[data-sample-sms]').forEach(btn => btn.addEventListener('click', () => {
  smsInput.value = smsInput.value.trim() ? smsInput.value.trim() + '\n\n' + btn.dataset.sampleSms : btn.dataset.sampleSms;
}));
document.getElementById('btn-parse-local').addEventListener('click', () => {
  const msgs = splitMessages(smsInput.value);
  if (!msgs.length) { setParseStatus('الصق رسالة بنك أولاً.', 'err'); return; }
  const parsed = msgs.map(parseSms).filter(Boolean);
  const failed = msgs.length - parsed.length;
  if (!parsed.length) { setParseStatus('ما قدرت أقرأ المبلغ. جرّب "تحليل أدق بالمساعد".', 'err'); return; }
  setParseStatus(`قرأت ${parsed.length} من ${msgs.length} رسالة${failed ? ' — الباقي جرّبه بالمساعد' : ''}.`);
  setPending(parsed, 'sms');
});
document.getElementById('btn-parse-ai').addEventListener('click', () => {
  const t = smsInput.value.trim();
  if (!t) { setParseStatus('الصق رسالة بنك أولاً.', 'err'); return; }
  aiParse({ text: t });
});
document.getElementById('shot-input').addEventListener('change', e => {
  const files = Array.from(e.target.files || []).slice(0, 5);
  e.target.value = '';
  if (files.length) aiParse({ images: files });
});
(async () => {
  const s = await getSample();
  if (s && s.limits) {
    try { const l = await s.limits(); if (l && l.images) document.getElementById('shot-label').classList.remove('hidden'); } catch (e) {}
  }
})();

document.getElementById('import-list').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.impCheck !== undefined) pendingImports[+t.dataset.impCheck].checked = t.checked;
  if (t.dataset.impBucket !== undefined) pendingImports[+t.dataset.impBucket].bucket = t.value;
  if (t.dataset.impCat !== undefined) pendingImports[+t.dataset.impCat].category = t.value;
  renderImportReview();
});
document.getElementById('import-list').addEventListener('click', e => {
  const b = e.target.closest('[data-imp-kind]');
  if (!b) return;
  const p = pendingImports[+b.dataset.impKind];
  p.kind = p.kind === 'out' ? 'in' : p.kind === 'in' ? 'transfer' : p.kind === 'transfer' ? 'claim' : 'out';
  if (p.kind === 'claim') { p.category = 'claim'; p.bucket = null; p.issuer = p.issuer || p.merchant; p.fp = claimKey({ ...p, issuer: p.issuer }); }
  if (p.kind === 'in') { p.category = detectIncomeCategory(p.raw || p.merchant); p.bucket = null; }
  else if (p.kind === 'transfer') { p.category = 'transfer'; p.bucket = null; }
  else if (p.kind === 'out') { p.category = state.categoryBudgets[detectCategory(p.merchant)] ? detectCategory(p.merchant) : 'other'; p.bucket = 'daily'; }
  renderImportReview();
});
document.getElementById('btn-review-clear').addEventListener('click', () => { pendingImports = []; renderImportReview(); setParseStatus(''); });
document.getElementById('btn-import-approve').addEventListener('click', () => {
  const chosen = pendingImports.filter(p => p.checked);
  if (!chosen.length) return;
  let added = 0;
  chosen.forEach(p => { if (addTransaction(p, { silent: true })) added++; });
  const fromServer = pendingImports.filter(p => p.pendingId).map(p => p.pendingId);
  if (fromServer.length) { syncMeta.dropPending.push(...fromServer); serverPending = serverPending.filter(x => !fromServer.includes(x.id)); persistSyncMeta(); scheduleSync(200); }
  showToast(added === chosen.length ? `تم اعتماد ${added} عملية` : `تم اعتماد ${added}، والباقي مسجل من قبل`);
  pendingImports = []; smsInput.value = ''; setParseStatus(''); renderAll();
});

// Manual form
document.querySelectorAll('input[name="tx-kind"]').forEach(r => r.addEventListener('change', fillCategorySelect));
document.getElementById('tx-date').value = todayKey();
document.getElementById('manual-tx-form').addEventListener('submit', e => {
  e.preventDefault();
  const kind = document.querySelector('input[name="tx-kind"]:checked')?.value || 'out';
  addTransaction({
    kind, amount: document.getElementById('tx-amount').value, merchant: document.getElementById('tx-merchant').value,
    bucket: document.getElementById('tx-bucket').value, category: document.getElementById('tx-category').value,
    cardId: document.getElementById('tx-card').value, date: document.getElementById('tx-date').value, source: 'manual'
  });
  document.getElementById('tx-amount').value = ''; document.getElementById('tx-merchant').value = '';
});

// Transactions list
document.getElementById('tx-filter').addEventListener('change', renderAll);
document.getElementById('tx-list').addEventListener('click', e => {
  const del = e.target.closest('[data-del-tx]');
  if (del) {
    const removed = state.transactions.find(t => t.id === del.dataset.delTx);
    deleteTransactions([del.dataset.delTx]); renderAll();
    showToast('تم حذف العملية', removed ? () => { delete syncMeta.del[removed.id]; state.transactions.unshift(removed); saveState({ tx: [removed.id] }); renderAll(); } : null);
    return;
  }
  const ed = e.target.closest('[data-edit-tx]');
  if (ed) { openTxEditor(ed.dataset.editTx); return; }
  const ob = e.target.closest('[data-to-ob]');
  if (ob) {
    const tx = state.transactions.find(t => t.id === ob.dataset.toOb);
    if (!tx) return;
    askConfirm('إضافة كالتزام شهري', `تضيف "${tx.merchant}" بمبلغ ${fmt2.format(tx.amount)} ر.س إلى الالتزامات الشهرية؟`, () => {
      state.obligations.push({ id: 'ob_' + Date.now(), name: tx.merchant, amount: Number(tx.amount), paid: true });
      saveState(); renderAll(); showToast(`تمت إضافة "${tx.merchant}" للالتزامات`);
    });
  }
});
document.getElementById('btn-clear-tx').addEventListener('click', () => {
  const w = getWindow();
  const n = state.transactions.filter(t => inWindow(t.date, w)).length;
  if (!n) return;
  askConfirm('حذف عمليات الفترة', `بتنحذف ${n} عملية بين ${w.startKey} و ${w.endKey}. العمليات خارج الفترة تبقى.`, () => {
    deleteTransactions(state.transactions.filter(t => inWindow(t.date, w)).map(t => t.id));
    renderAll(); showToast('تم حذف عمليات الفترة');
  });
});

// Archive
document.getElementById('btn-archive-cycle').addEventListener('click', () => {
  const w = getWindow(); const m = computeMetrics(w);
  askConfirm('حفظ تقرير الفترة', `يُحفظ تقرير ${w.label} (مصروف ${fmt2.format(m.totalSpent)} ر.س)، ويُصفّر تعليم الالتزامات المسددة وتنقص مدة الالتزامات المؤقتة شهراً. العمليات تبقى في السجل.`, () => {
    state.archives.unshift({ date: todayKey(), label: `${PERIOD_LABELS[w.type]}: ${w.label}`, spent: m.totalSpent, income: m.effectiveIncome, saved: Math.max(0, m.netSavings), txCount: m.txs.length });
    state.shoppingBonusFromDaily = 0; state.tomorrowBonusFromDaily = 0; state.rolloverDates = [];
    state.obligations.forEach(o => o.paid = false);
    state.tempObligations = state.tempObligations.map(t => ({ ...t, monthsLeft: Number(t.monthsLeft || 1) - 1, paid: false })).filter(t => t.monthsLeft > 0);
    saveState(); renderAll(); showToast('تم حفظ التقرير');
  });
});

// Obligations
document.getElementById('obligations-list').addEventListener('change', e => {
  const c = e.target.closest('[data-toggle-ob]'); if (!c) return;
  const ob = state.obligations.find(o => o.id === c.dataset.toggleOb); if (ob) { ob.paid = c.checked; ob.paidAt = c.checked ? Date.now() : null; saveState(); renderAll(); }
});
document.getElementById('obligations-list').addEventListener('click', e => {
  const b = e.target.closest('[data-del-ob]'); if (!b) return;
  state.obligations = state.obligations.filter(o => o.id !== b.dataset.delOb); saveState(); renderAll(); showToast('تم حذف الالتزام');
});
document.getElementById('add-obligation-form').addEventListener('submit', e => {
  e.preventDefault();
  const name = document.getElementById('new-ob-name').value.trim(), amount = parseFloat(document.getElementById('new-ob-amount').value);
  const type = document.getElementById('new-ob-type').value, day = parseInt(toLatinDigits(document.getElementById('new-ob-day').value), 10);
  if (!name || !(amount > 0)) return;
  state.obligations.push({ id: 'ob_' + Date.now(), name, amount, type, dueDay: day >= 1 && day <= 31 ? day : null, paid: false });
  saveState(); renderAll(); e.target.reset(); document.getElementById('new-ob-type').value = type; showToast(`تمت إضافة "${name}"`);
});
document.getElementById('temp-obligations-list').addEventListener('change', e => {
  const c = e.target.closest('[data-toggle-temp]'); if (!c) return;
  const it = state.tempObligations.find(t => t.id === c.dataset.toggleTemp); if (it) { it.paid = c.checked; it.paidAt = c.checked ? Date.now() : null; saveState(); renderAll(); }
});
document.getElementById('temp-obligations-list').addEventListener('click', e => {
  const inc = e.target.closest('[data-inc-temp]');
  if (inc) {
    const it = state.tempObligations.find(t => t.id === inc.dataset.incTemp), v = Number(inc.dataset.incVal || 50);
    if (it) { it.amount = Number(it.amount || 0) + v; saveState(); renderAll(); showToast(`زاد "${it.name}" ${v} ر.س`); }
    return;
  }
  const b = e.target.closest('[data-del-temp]'); if (!b) return;
  state.tempObligations = state.tempObligations.filter(t => t.id !== b.dataset.delTemp); saveState(); renderAll(); showToast('تم حذف البند');
});
document.getElementById('add-temp-form').addEventListener('submit', e => {
  e.preventDefault();
  const name = document.getElementById('new-temp-name').value.trim(), amount = parseFloat(document.getElementById('new-temp-amount').value);
  const type = document.getElementById('new-temp-type').value, monthsLeft = Math.max(1, parseInt(document.getElementById('new-temp-months').value, 10) || 1);
  if (!name || !(amount > 0)) return;
  state.tempObligations.push({ id: 'tmp_' + Date.now(), name, amount, type, monthsLeft, paid: false });
  saveState(); renderAll(); e.target.reset(); document.getElementById('new-temp-months').value = '1'; showToast(`تمت إضافة "${name}"`);
});

// Plan inputs
document.getElementById('in-year-start').innerHTML = MONTHS_AR.map((m, i) => `<option value="${i}">${m}</option>`).join('');
document.getElementById('in-track-only').addEventListener('change', e => { state.plan.trackOnly = e.target.checked; saveState(); renderAll(); showToast(e.target.checked ? 'وضع التتبع: بدون حدود' : 'رجعت الحدود اليومية والأسبوعية'); });
document.getElementById('in-income-mode').addEventListener('change', e => {
  state.plan.incomeMode = e.target.value;
  if (e.target.value === 'flex') { state.plan.salaryDay = 1; state.plan.weekendShift = 'none'; showToast('الدخل المتغير: الشهر صار من أول الشهر لآخره'); }
  periodOffset = 0; saveState(); renderAll();
});
document.getElementById('btn-flex-start').addEventListener('click', () => {
  const v = parseFloat(document.getElementById('in-flex-start').value);
  if (!(v >= 0)) { showToast('اكتب المبلغ اللي معك الحين'); return; }
  state.plan.flexStart = Math.round(v * 100) / 100; state.plan.flexStartDate = todayKey();
  saveState(); renderAll(); showToast(`بدأ الحساب من ${fmt2.format(v)} ر.س`);
});
document.getElementById('in-salary').addEventListener('input', e => { const v = parseFloat(e.target.value); if (!isNaN(v) && v >= 0) { state.salary = v; saveState(); renderAll(); } });
document.getElementById('in-weekend-shift').addEventListener('change', e => { state.plan.weekendShift = e.target.checked ? 'saudi' : 'none'; periodOffset = 0; saveState(); renderAll(); });
function nextPaydayText() {
  const day = Number(state.plan.salaryDay) || 27, shift = state.plan.weekendShift || 'saudi';
  const t = new Date(); const today = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  let idx = today.getFullYear() * 12 + today.getMonth();
  if (payDate(idx, day, shift) < today) idx += 1;
  const d = payDate(idx, day, shift), plain = monthDate(idx, day);
  const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  return `${d.getTime() === today.getTime() ? 'الراتب اليوم' : 'الراتب الجاي'}: ${DAYS[d.getDay()]} ${fmtDate(d)}${d.getTime() !== plain.getTime() ? ` (بدل ${DAYS[plain.getDay()]} ${plain.getDate()})` : ''}`;
}
document.getElementById('in-salary-day').addEventListener('change', e => { const v = parseInt(e.target.value, 10); if (v >= 1 && v <= 31) { state.plan.salaryDay = v; periodOffset = 0; saveState(); renderAll(); } });
document.getElementById('in-week-start').addEventListener('change', e => { state.plan.weekStart = Number(e.target.value); saveState(); renderAll(); });
document.getElementById('in-year-start').addEventListener('change', e => { state.plan.yearStartMonth = Number(e.target.value); saveState(); renderAll(); });
Object.entries({ daily: 'sl-daily', weekly: 'sl-weekly', shopping: 'sl-shopping', car: 'sl-car', occasions: 'sl-occasions', emergency: 'sl-emergency' }).forEach(([k, id]) => {
  const slider = document.getElementById(id);
  const lab = document.createElement('label');
  lab.className = 'flex items-center gap-1.5 text-[11px] text-slate-400 mt-1 cursor-pointer w-fit';
  lab.innerHTML = `<input type="checkbox" data-nolimit="${k}" class="w-3.5 h-3.5 accent-emerald-500"> بدون حد (تتبّع بس)`;
  slider.after(lab);
  lab.querySelector('input').addEventListener('change', e => {
    state.plan.noLimit = { ...(state.plan.noLimit || {}), [k]: e.target.checked };
    saveState(); renderAll(); showToast(e.target.checked ? 'صار بدون حد، ويتتبع الصرف بس' : 'رجع له الحد');
  });
});
[['sl-daily', 'dailyLimit'], ['sl-weekly', 'weeklyLimit'], ['sl-shopping', 'shoppingMonthly'], ['sl-car', 'carMonthly'], ['sl-occasions', 'occasionsMonthly'], ['sl-emergency', 'emergencyMonthly']]
  .forEach(([id, key]) => document.getElementById(id).addEventListener('input', e => { state.plan[key] = parseFloat(e.target.value); saveState(); renderAll(); }));
document.querySelectorAll('.boost-btn').forEach(b => b.addEventListener('click', () => { state.plan.emergencyBoost = b.dataset.boost; saveState(); renderAll(); }));

// Copy
function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => showToast('تم النسخ')).catch(() => fallbackCopy(text));
  else fallbackCopy(text);
}
function fallbackCopy(text) {
  const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); showToast('تم النسخ'); } catch (e) {} document.body.removeChild(ta);
}
document.querySelectorAll('[data-copy-target]').forEach(btn => btn.addEventListener('click', () => {
  const el = document.getElementById(btn.dataset.copyTarget); if (el) copyText(el.textContent.trim());
}));

// Import backup
document.getElementById('import-json').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const raw = JSON.parse(await f.text());
    // A wallet file adds or updates accounts and their stocks; plan and transactions stay as they are.
    if (raw && raw.type === 'mizaniyati-wallet' && Array.isArray(raw.accounts)) {
      const names = raw.accounts.map(a => a.name).join('، ');
      askConfirm('استيراد المحفظة', `تُضاف أو تُحدَّث: ${names}. الخطة والعمليات تبقى كما هي.`, () => {
        state.accounts = state.accounts || [];
        const now = Date.now();
        raw.accounts.forEach((a, i) => {
          if (!a || !a.name || !ACCOUNT_TYPES[a.type]) return;
          const digits = String(a.digits || '').replace(/\D/g, '').slice(-4) || null;
          let acc = state.accounts.find(x => !x.archived && ((digits && x.digits === digits) || x.name === a.name));
          if (!acc) { acc = { id: 'acc_' + (now + i).toString(36), holdings: [] }; state.accounts.push(acc); }
          Object.assign(acc, { name: String(a.name).slice(0, 40), type: a.type, digits, opening: Math.round((Number(a.opening) || 0) * 100) / 100, openingAt: now });
          if (Array.isArray(a.holdings)) acc.holdings = a.holdings.filter(h => h && h.symbol && Number(h.qty) > 0).map((h, j) => ({
            id: 'h_' + (now + i * 100 + j).toString(36), symbol: String(h.symbol).toUpperCase().slice(0, 12), name: String(h.name || '').slice(0, 40),
            qty: Number(h.qty), avgCost: Number(h.avgCost) || 0, price: Number(h.price) || null, priceAt: Number(h.price) ? now : null }));
        });
        saveState(); renderAll(); showToast('تم استيراد المحفظة');
      });
      return;
    }
    const parsed = normalizeState(raw);
    // A plan-only file (no "transactions") replaces the budget settings and keeps every recorded transaction.
    if (!Array.isArray(raw.transactions)) {
      askConfirm('استيراد خطة الميزانية', `تُستبدل الخطة (الراتب، ${parsed.obligations.length} التزامات، ${parsed.goals.length} ديون وأهداف، الصناديق). عملياتك المسجلة تبقى كما هي.`, () => {
        // the plan file only carries the plan: accounts, stocks, saved shop rules and cards it doesn't mention stay
        const keep = state.transactions;
        state = normalizeState({ ...state, ...raw, transactions: keep }); periodOffset = 0;
        saveState(); renderAll(); showToast('تم استيراد الخطة');
      });
      return;
    }
    askConfirm('استيراد نسخة احتياطية', `تُستبدل بياناتك الحالية بالنسخة (${parsed.transactions.length} عملية، ${parsed.obligations.length} التزامات).`, () => {
      const oldIds = state.transactions.map(t => t.id);
      state = parsed; periodOffset = 0;
      saveState({ del: oldIds.filter(id => !parsed.transactions.some(t => t.id === id)), tx: parsed.transactions.map(t => t.id) });
      saveState(); renderAll(); showToast('تم الاستيراد');
    });
  } catch (err) { showToast('الملف ليس نسخة احتياطية صحيحة'); }
});

// Goals
document.getElementById('smart-goal-presets').addEventListener('click', e => {
  const btn = e.target.closest('[data-smart-preset]'); if (!btn) return;
  const p = SMART_GOAL_BENCHMARKS[btn.dataset.smartPreset]; if (!p) return;
  activeSmartGoalType = p.type;
  document.getElementById('sa-name').value = p.name; document.getElementById('sa-amount').value = p.amount; document.getElementById('sa-months').value = p.months;
  document.getElementById('sa-range-hint').textContent = p.hint;
  document.querySelectorAll('[data-smart-preset]').forEach(b => {
    b.className = b === btn ? 'px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-semibold transition' : 'px-3 py-1.5 rounded-xl bg-[#1c2623] hover:bg-[#263530] text-slate-200 text-xs font-medium transition';
  });
  updateSmartAnalyzer();
});
['sa-amount', 'sa-months', 'sa-name'].forEach(id => document.getElementById(id).addEventListener('input', () => updateSmartAnalyzer()));
document.getElementById('btn-sa-add-goal').addEventListener('click', () => {
  const name = document.getElementById('sa-name').value.trim(), target = parseFloat(document.getElementById('sa-amount').value);
  if (!name || !(target > 0)) return;
  state.goals.push({ id: 'g_' + Date.now(), name, type: activeSmartGoalType, target, paid: 0 }); saveState(); renderAll(); showToast(`تمت إضافة "${name}" لأهدافك`);
});
document.getElementById('goals-list').addEventListener('click', e => {
  const d = e.target.closest('[data-del-goal]');
  if (d) { state.goals = state.goals.filter(g => g.id !== d.dataset.delGoal); saveState(); renderAll(); showToast('تم حذف الهدف'); return; }
  const ln = e.target.closest('[data-loan]');
  if (ln) {
    const g = state.goals.find(x => x.id === ln.dataset.goal); if (!g) return;
    const input = document.querySelector(`[data-loan-amt="${CSS.escape(g.id)}"]`);
    const amt = Math.round(parseFloat(input.value) * 100) / 100;
    if (!(amt > 0)) { showToast('اكتب المبلغ أولاً'); input.focus(); return; }
    applyLoan(g, ln.dataset.loan, amt);
    saveState(); renderAll(); return;
  }
  const p = e.target.closest('[data-pay-goal]');
  if (p) {
    const g = state.goals.find(x => x.id === p.dataset.payGoal); if (!g) return;
    g.paid = p.dataset.payVal === 'full' ? Number(g.target) : Math.min(Number(g.target), Number(g.paid || 0) + Number(p.dataset.payVal));
    saveState(); renderAll(); showToast(`تم تحديث "${g.name}"`);
  }
});
document.getElementById('add-goal-form').addEventListener('submit', e => {
  e.preventDefault();
  const name = document.getElementById('new-goal-name').value.trim(), target = parseFloat(document.getElementById('new-goal-target').value), type = document.getElementById('new-goal-type').value;
  if (!name || !(target > 0)) return;
  state.goals.push({ id: 'g_' + Date.now(), name, type, target, paid: 0 }); saveState(); renderAll(); e.target.reset(); showToast(`تمت إضافة "${name}"`);
});
document.getElementById('add-extra-form').addEventListener('submit', e => {
  e.preventDefault();
  const source = document.getElementById('extra-source').value.trim(), amount = parseFloat(document.getElementById('extra-amount').value), target = document.getElementById('extra-target').value;
  if (!source || !(amount > 0)) return;
  if (target === 'debts') {
    let pool = amount;
    state.goals.forEach(g => {
      if (pool <= 0 || g.type === 'lent') return;
      const rem = Math.max(0, Number(g.target) - Number(g.paid || 0));
      if (rem > 0) { const take = Math.min(rem, pool); g.paid = Number((Number(g.paid || 0) + take).toFixed(2)); pool = Number((pool - take).toFixed(2)); }
    });
  }
  state.extraIncomes.unshift({ id: 'ex_' + Date.now(), date: todayKey(), source, amount, target });
  saveState(); renderAll(); e.target.reset(); showToast(`تمت إضافة ${fmt2.format(amount)} ر.س إلى ${EXTRA_TARGET_LABELS[target]}`);
});
document.getElementById('extra-income-list').addEventListener('click', e => {
  const b = e.target.closest('[data-del-extra]'); if (!b) return;
  state.extraIncomes = state.extraIncomes.filter(x => x.id !== b.dataset.delExtra); saveState(); renderAll(); showToast('تم الحذف');
});

// Assistant events
document.querySelectorAll('[data-ask]').forEach(b => b.addEventListener('click', () => askAssistant(b.dataset.ask)));
document.getElementById('chat-form').addEventListener('submit', e => {
  e.preventDefault();
  const inp = document.getElementById('chat-input'); const q = inp.value; inp.value = ''; askAssistant(q);
});
document.getElementById('btn-chat-clear').addEventListener('click', () => { chatHistory = []; renderChatEmpty(); });

// Export & reset
function downloadFile(filename, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
document.getElementById('btn-export-json').addEventListener('click', () => {
  downloadFile(`my-budget-${todayKey()}.json`, JSON.stringify({ ...settingsPayload(), transactions: state.transactions }, null, 2), 'application/json');
  showToast('تم تنزيل النسخة الاحتياطية');
});
document.getElementById('btn-export-csv').addEventListener('click', () => {
  const w = getWindow();
  const rows = state.transactions.filter(t => t.kind !== 'claim' && inWindow(t.date, w)).sort((a, b) => a.date.localeCompare(b.date));
  const KIND = { out: 'سحب', in: 'إيداع', transfer: 'تحويل' };
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const lines = [['التاريخ', 'النوع', 'المبلغ (ر.س)', 'المحل / الوصف', 'الفئة', 'الصندوق', 'البطاقة', 'العملة الأصلية', 'المبلغ الأصلي'].map(cell).join(',')];
  for (const t of rows) {
    const cat = t.kind === 'in' ? INCOME_CATS[t.category] : t.kind === 'transfer' ? '' : catLabel(t.category);
    const card = state.cards.find(c => c.id === t.cardId);
    lines.push([t.date, KIND[t.kind], t.amount.toFixed(2), t.merchant, cat, t.kind === 'out' ? BUCKET_META[t.bucket]?.label : '', card ? `${card.name} *${card.digits}` : '', t.currency && t.currency !== 'SAR' ? t.currency : '', t.originalAmount ?? ''].map(cell).join(','));
  }
  downloadFile(`budget-${w.startKey}_${w.endKey}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  showToast(`تم تنزيل ${rows.length} عملية (يفتح في Excel)`);
});
document.getElementById('btn-reset-defaults').addEventListener('click', () => {
  askConfirm('استعادة القيم الافتراضية', 'يرجع الراتب والالتزامات والخطة للقيم الأساسية وتنحذف كل العمليات.', () => {
    const ids = state.transactions.map(t => t.id);
    state = structuredClone(DEFAULT_STATE); state.fx = { ...DEFAULT_FX }; periodOffset = 0;
    saveState({ del: ids }); saveState(); renderAll(); showToast('تمت الاستعادة');
  });
});

renderChatEmpty();
renderAll();
connectCloud();
hostReady.then(() => {
  renderHostPanel();
  if (!HOST.owner) return;
  syncNow();
  loadAdvHistory();
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 30000);
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && HOST.owner) syncNow(); });
window.addEventListener('online', () => { if (HOST.owner) syncNow(); });
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
refreshSharedShops();
checkForUpdate();
