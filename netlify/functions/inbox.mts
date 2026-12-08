import type { Config, Context } from "@netlify/functions";
import { db, getOwner, sha256, safeEqual, randomToken, json, riyadhNow, extractJson } from "../lib/auth.mts";
import { applyRules } from "../../public/js/rules.mjs";
import { budgetOfTx } from "../../public/js/budgets.mjs";
import { isBigPurchase } from "../../public/js/smart.mjs";
import { parseBankSms, looksLikeTransaction, smsFingerprint, toLatinDigits, claimKey, claimMatchesPayment, DEFAULT_FX } from "../../public/js/parser.mjs";

// Write-only inbox for iPhone Shortcuts / Android Tasker.
// POST /api/inbox/<inbox-token>   body: {"text": "..."} | plain text
// The message is read on the server right away and saved as a transaction,
// so it is recorded once even when several devices are open.
// The response has a short Arabic "message" the shortcut can show as a notification.
// Optional "ai": the on-device model's reading of the same message (Apple Intelligence "Use Model"),
// used only when the built-in reader cannot read the message. It is validated before it is saved.
const KIND_AR: Record<string, string> = { out: "سحب", in: "إيداع", transfer: "تحويل بين حساباتك" };

export default async (req: Request, context: Context) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const token = (context.params?.token || req.headers.get("x-inbox-token") || "").trim();
  const owner = await getOwner();
  if (!owner?.inbox_hash || token.length < 20 || !safeEqual(await sha256(token), owner.inbox_hash)) {
    return json({ status: "unauthorized", message: "رابط الربط غير صحيح. جهّز الربط من التطبيق." }, 401);
  }

  let text = "", aiReply: unknown = null;
  const type = req.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const body = await req.json().catch(() => ({}));
    text = String(body.text ?? body.message ?? body.body ?? "");
    aiReply = body.ai ?? null;
  } else if (type.includes("form")) {
    const form = await req.formData().catch(() => null);
    text = String(form?.get("text") ?? "");
  } else {
    text = await req.text();
  }
  text = text.trim().slice(0, 2000);
  if (!text) return json({ status: "empty", message: "الرسالة فارغة" }, 400);
  const sql = db().sql;
  const settingsRow = await sql<{ data: any }>`SELECT data FROM settings WHERE id = 1`;
  const settings = settingsRow[0]?.data || {};
  const now = riyadhNow();
  let parsed: any = looksLikeTransaction(text)
    ? parseBankSms(text, { cards: settings.cards || [], today: now.date, fx: { ...DEFAULT_FX, ...(settings.fx || {}) } })
    : null;
  let source = "shortcut";

  if (!parsed && aiReply != null) {
    const ai = fromModel(aiReply, settings, now.date);
    if (ai === "skip") {
      await sql`DELETE FROM pending_messages WHERE text = ${text}`;
      return json({ status: "ignored", message: "ليست عملية بنكية" });
    }
    if (ai) { parsed = ai; source = "ai_device"; await sql`DELETE FROM pending_messages WHERE text = ${text}`; }
  }
  if (!parsed && !looksLikeTransaction(text)) return json({ status: "ignored", message: "ليست عملية بنكية" });
  if (!parsed) {
    const exists = await sql`SELECT 1 FROM pending_messages WHERE text = ${text} LIMIT 1`;
    if (!exists.length) await sql`INSERT INTO pending_messages (id, text) VALUES (${"pm_" + randomToken(8)}, ${text})`;
    return json({ status: "pending", message: "وصلت الرسالة وتحتاج مراجعة في التطبيق" });
  }

  if (parsed.kind === "out" || parsed.ewallet) parsed = applyRules(parsed, { obligations: settings.obligations || [], merchantRules: settings.merchantRules || {}, cards: settings.cards || [] }, text);
  const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (parsed.kind === "claim") return saveClaim(parsed, now);

  // One Apple Pay purchase can arrive twice: the Wallet notification and the bank's SMS, worded
  // differently. But two real purchases of the same amount happen too (two Steam top-ups), so nothing
  // is merged here: a likely twin is flagged and the owner decides in the app with one tap.
  const channel = /(?:مبلغ|بطاقة|من|لدى|رصيد)\s*[:：]/.test(text) ? "sms" : "wallet";
  let possibleDupOf: string | null = null;
  if (parsed.kind === "out" || parsed.kind === "in" || parsed.kind === "transfer") {
    const since = Date.now() - 10 * 60 * 1000;
    const near = await sql<{ id: string; data: any }>`
      SELECT id, data FROM transactions
      WHERE NOT deleted AND data->>'kind' = ${parsed.kind} AND data->>'source' = 'shortcut'
        AND (data->>'amount')::numeric = ${parsed.amount} AND (data->>'createdAt')::bigint > ${since}
      ORDER BY (data->>'createdAt')::bigint DESC`;
    const twin = near.find(r => !r.data.possibleDupOf && !r.data.dupResolved
      && (r.data.channel || (r.data.accountDigits ? "sms" : "wallet")) !== channel);
    if (twin) possibleDupOf = twin.id;
  }

  const fp = smsFingerprint(text);
  const id = "tx_" + Date.now().toString(36) + "_" + randomToken(4);
  const updatedAt = Date.now();
  const data = {
    id, kind: parsed.kind, amount: parsed.amount, merchant: parsed.merchant, merchantRaw: parsed.merchantRaw || null, needsCategory: parsed.needsCategory || undefined, category: parsed.category,
    bucket: parsed.bucket, cardId: parsed.cardId, date: parsed.date || now.date,
    hour: parsed.hour ?? now.hour, currency: parsed.currency, originalAmount: parsed.originalAmount,
    fxApprox: parsed.fxApprox, source, channel, possibleDupOf, fp, createdAt: updatedAt, updatedAt,
    // the message as it arrived, so the owner can see what the bank sent when the shop was not found
    raw: parsed.merchant === 'عملية بنكية' ? text.slice(0, 600) : undefined,
    obligationId: parsed.obligationId || null, accountDigits: parsed.accountDigits || null, balanceAfter: Number.isFinite(parsed.balanceAfter) ? parsed.balanceAfter : null, loanRemaining: Number.isFinite(parsed.loanRemaining) ? parsed.loanRemaining : null, payPeriod: parsed.payPeriod || null, invest: parsed.invest || null, savings: parsed.savings || null, ewallet: parsed.ewallet || null, walletName: parsed.walletName || null, broker: parsed.broker || null,
  };
  const rows = await sql`
    INSERT INTO transactions (id, data, updated_at, deleted, seq, fingerprint)
    VALUES (${id}, ${JSON.stringify(data)}::jsonb, ${updatedAt}, false, nextval('change_seq'), ${fp})
    ON CONFLICT (fingerprint) DO NOTHING RETURNING id`;
  if (!rows.length) return json({ status: "duplicate", message: "هذه الرسالة مسجلة من قبل" });

  // A payment that settles an open bill closes it.
  let settled = "";
  if (parsed.kind === "out") {
    const open = await sql<{ id: string; data: any }>`
      SELECT id, data FROM transactions WHERE NOT deleted AND data->>'kind' = 'claim' AND data->>'status' = 'open'`;
    const hit = open.find(r => claimMatchesPayment(r.data, parsed, text));
    if (hit) {
      const t = Date.now();
      const closed = { ...hit.data, status: "paid", paidTxId: id, paidDate: data.date, updatedAt: t };
      await sql`UPDATE transactions SET data = ${JSON.stringify(closed)}::jsonb, updated_at = ${t}, seq = nextval('change_seq') WHERE id = ${hit.id}`;
      settled = ` · سُددت مطالبة ${hit.data.issuer}`;
    }
  }
  // where this leaves the day, so the notification says more than the amount
  let today = "";
  if (parsed.kind === "out" && !parsed.obligationId) {
    try { today = await dayStatus(sql, settings, data, now.date); } catch (e) { today = ""; }
  }
  return json({
    status: "added",
    kind: parsed.kind,
    amount: parsed.amount,
    today: today || undefined,
    message: `${KIND_AR[parsed.kind]} ${fmt(parsed.amount)} ر.س${parsed.kind === "out" || (parsed.kind === "transfer" && (parsed.ewallet || parsed.savings || parsed.invest)) ? " · " + parsed.merchant : ""}${parsed.obligationId ? " · التزام ثابت" : ""}${settled}${possibleDupOf ? " · يمكن تكون نفس العملية اللي قبلها، أكّدها في التطبيق" : ""}${today ? " · " + today : ""}`,
  });
};

/** "باقي لك اليوم 20 ر.س" / "تجاوزت حد اليوم بـ 15 ر.س" / "صرفك اليوم 80 ر.س", or the inner budget it went to. */
async function dayStatus(sql: any, settings: any, tx: any, date: string): Promise<string> {
  const status = await dayLeft(sql, settings, tx, date);
  // a purchase far bigger than the usual ones is worth a second look (a mistake, or not you)
  let big = "";
  try {
    const since = new Date(Date.parse(date) - 90 * 864e5).toISOString().slice(0, 10);
    const rows = await sql<{ amount: string }>`
      SELECT data->>'amount' AS amount FROM transactions WHERE NOT deleted AND data->>'kind' = 'out' AND data->>'date' >= ${since} AND data->>'date' < ${date}`;
    if (isBigPurchase(Number(tx.amount) || 0, rows.map((r: any) => Number(r.amount) || 0))) big = "أكبر من عادتك بكثير";
  } catch (e) { big = ""; }
  return [status, big].filter(Boolean).join(" · ");
}

async function dayLeft(sql: any, settings: any, tx: any, date: string): Promise<string> {
  const fmt0 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const state = { budgets: settings.budgets || [], cards: settings.cards || [] };
  const inBudget = budgetOfTx(tx, state);
  if (inBudget) return `من ميزانية «${(state.budgets.find((b: any) => b.id === inBudget) || {}).name || ""}»`;
  const held = new Set(state.cards.filter((c: any) => c.holder).map((c: any) => c.id));
  if (held.has(tx.cardId)) return "";
  if (tx.bucket !== "daily") return "";
  const rows = await sql<{ data: any }>`
    SELECT data FROM transactions WHERE NOT deleted AND data->>'kind' = 'out' AND data->>'date' = ${date}`;
  const spent = rows.map((r: any) => r.data)
    .filter((t: any) => t.bucket === "daily" && !held.has(t.cardId) && !budgetOfTx(t, state))
    .reduce((s: number, t: any) => s + (Number(t.amount) || 0), 0);
  const plan = settings.plan || {};
  const limit = plan.trackOnly || (plan.noLimit || {}).daily ? 0 : Number(plan.dailyLimit) || 0;
  if (!limit) return `صرفك اليوم ${fmt0(spent)} ر.س`;
  const left = Math.round((limit - spent) * 100) / 100;
  return left >= 0 ? `باقي لك اليوم ${fmt0(left)} ر.س` : `تجاوزت حد اليوم بـ ${fmt0(-left)} ر.س`;
}

export const config: Config = {
  path: ["/api/inbox/:token", "/api/inbox"],
  method: "POST",
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

const OUT_FALLBACK_BUCKET: Record<string, string> = { car: "car", shopping: "shopping", bnpl: "shopping" };

/** Validate the on-device model's JSON. Returns a parsed transaction, "skip", or null when unusable. */
function fromModel(reply: unknown, settings: any, today: string): any {
  const o = typeof reply === "object" && reply ? reply as any : extractJson(reply);
  if (!o || typeof o !== "object") return null;
  if (o.skip === true || o.is_transaction === false) return "skip";
  const kind = ["out", "in", "transfer"].includes(o.kind) ? o.kind : null;
  const amount = Math.round(Number(toLatinDigits(String(o.amount ?? "")).replace(/[^0-9.]/g, "")) * 100) / 100;
  if (!kind || !(amount > 0) || amount > 10_000_000) return null;
  const merchant = String(o.merchant || (kind === "in" ? "إيداع" : kind === "transfer" ? "تحويل بين حساباتك" : "عملية بنكية")).replace(/[<>]/g, "").trim().slice(0, 40);
  const cats = settings.categoryBudgets || {};
  const inCats = ["in_salary", "in_transfer", "in_refund", "in_dividend", "in_other"];
  const category = kind === "in" ? (inCats.includes(o.category) ? o.category : "in_other")
    : kind === "transfer" ? "transfer"
    : (cats[o.category] || ["coffee", "delivery", "shopping", "bnpl", "car", "other"].includes(o.category) ? o.category : "other");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(o.date || "") && o.date <= today ? o.date : today;
  return {
    kind, amount, merchant, category, date, hour: null, currency: "SAR", originalAmount: null, fxApprox: false,
    bucket: kind === "out" ? (OUT_FALLBACK_BUCKET[category] || (amount >= 120 ? "weekly" : "daily")) : null,
    cardId: (settings.cards || [])[0]?.id || null,
  };
}

/** Save a bill / overdue reminder / fine. A repeated reminder updates the open entry instead of adding one. */
async function saveClaim(c: any, now: { date: string; hour: number }) {
  const sql = db().sql;
  const key = claimKey(c);
  const amountTxt = Number(c.amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const t = Date.now();
  const found = await sql<{ id: string; data: any }>`SELECT id, data FROM transactions WHERE fingerprint = ${key} AND NOT deleted LIMIT 1`;
  if (found.length) {
    const old = found[0].data;
    if (old.status !== "open") return json({ status: "duplicate", message: `مطالبة ${c.issuer} مسددة من قبل` });
    const upd = { ...old, amount: c.amount, overdue: c.overdue || old.overdue, dueDate: c.dueDate || old.dueDate, note: c.note || old.note, lastReminder: now.date, reminders: (old.reminders || 1) + 1, updatedAt: t };
    await sql`UPDATE transactions SET data = ${JSON.stringify(upd)}::jsonb, updated_at = ${t}, seq = nextval('change_seq') WHERE id = ${found[0].id}`;
    return json({ status: "claim_updated", kind: "claim", amount: c.amount, message: `تذكير: ${c.issuer} ${amountTxt} ر.س مستحقة` });
  }
  const id = "cl_" + t.toString(36) + "_" + randomToken(4);
  const data = {
    id, kind: "claim", status: "open", amount: c.amount, merchant: c.issuer, issuer: c.issuer, ref: c.ref, dueDate: c.dueDate,
    overdue: c.overdue, note: c.note, category: "claim", bucket: null, cardId: null, date: now.date, hour: now.hour,
    currency: "SAR", source: "shortcut", fp: key, reminders: 1, createdAt: t, updatedAt: t,
  };
  await sql`
    INSERT INTO transactions (id, data, updated_at, deleted, seq, fingerprint)
    VALUES (${id}, ${JSON.stringify(data)}::jsonb, ${t}, false, nextval('change_seq'), ${key})
    ON CONFLICT (fingerprint) DO NOTHING`;
  const due = c.dueDate ? ` · تستحق ${c.dueDate}` : c.overdue ? " · متأخرة" : "";
  return json({ status: "claim", kind: "claim", amount: c.amount, message: `مطالبة ${c.issuer} ${amountTxt} ر.س${due}` });
}
