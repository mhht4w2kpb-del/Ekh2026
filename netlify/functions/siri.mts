import type { Config, Context } from "@netlify/functions";
import { db, getOwner, tokenMatches, json, riyadhNow, extractJson } from "../lib/auth.mts";
import { computeWindow, keyOf } from "../../public/js/period.mjs";

// Siri / Apple Intelligence shortcuts. The on-device model does the thinking;
// this function supplies the numbers and checks the model's answer before saving anything.
//
// GET  /api/siri/<token>/summary          -> { message, prompt }
//      message: short Arabic summary Siri can read out; prompt: ready-made instructions + data for "Use Model".
// POST /api/siri/<token>/budgets          body {"ai": "<model reply>"}  -> { message }  (preview, changes nothing)
// POST /api/siri/<token>/budgets?apply=1  body {"ai": "<model reply>"}  -> { message }  (saves the new limits)
const DEFAULT_CATS: Record<string, { label: string; limit: number }> = {
  coffee: { label: "المقاهي", limit: 450 }, delivery: { label: "التوصيل والمطاعم", limit: 900 },
  shopping: { label: "التسوّق", limit: 600 }, bnpl: { label: "تابي وتمارا", limit: 500 },
  car: { label: "السيارة والصيانة", limit: 400 }, other: { label: "أخرى", limit: 500 },
};
const r0 = (n: number) => Math.round(n);

async function loadSettings() {
  const rows = await db().sql<{ data: any }>`SELECT data FROM settings WHERE id = 1`;
  const s = rows[0]?.data || {};
  return {
    s,
    plan: { periodType: "monthly", salaryDay: 27, weekStart: 0, yearStartMonth: 0, dailyLimit: 50, weeklyLimit: 200, ...(s.plan || {}) },
    cats: s.categoryBudgets && Object.keys(s.categoryBudgets).length ? s.categoryBudgets : DEFAULT_CATS,
  };
}

async function spendByCategory(startKey: string, endKey: string, salary = 0) {
  const rows = await db().sql<{ data: any }>`
    SELECT data FROM transactions
    WHERE NOT deleted AND data->>'date' >= ${startKey} AND data->>'date' <= ${endKey}`;
  const byCat: Record<string, number> = {}, merchants: Record<string, number> = {};
  let spent = 0, bills = 0, deposits = 0, salaryIn = 0;
  // same rules as the app: a salary-sized deposit is the salary; a fixed bill paid is the obligation, not extra spending
  const NOT_INCOME = ["in_dividend", "in_loan", "in_loan_back"];
  const salaryLike = (t: any) => t.category === "in_salary" || (!NOT_INCOME.includes(t.category) && salary > 0 && Math.abs((Number(t.amount) || 0) - salary) <= salary * 0.15);
  for (const { data: t } of rows) {
    const a = Number(t.amount) || 0;
    if (t.kind === "out" && t.bucket === "fixed") { bills += a; continue; }
    if (t.kind === "out") {
      spent += a; byCat[t.category || "other"] = (byCat[t.category || "other"] || 0) + a;
      merchants[t.merchant] = (merchants[t.merchant] || 0) + a;
    } else if (t.kind === "in") { if (salaryLike(t)) salaryIn += a; else if (!NOT_INCOME.includes(t.category)) deposits += a; }
  }
  return { byCat, merchants, spent, bills, deposits, salaryIn, count: rows.length };
}

async function summary() {
  const { s, plan, cats } = await loadSettings();
  const now = riyadhNow();
  const [y, m, d] = now.date.split("-").map(Number);
  const today = new Date(y, m - 1, d);
  // Budget reviews always look at the monthly cycle (salary to salary), whatever view the app shows.
  const monthly = { ...plan, periodType: "monthly" };
  const w = computeWindow(monthly, 0, today);
  const cur = await spendByCategory(w.startKey, w.endKey, Number(s.salary) || 0);
  const history: Record<string, number> = {};
  let histMonths = 0;
  for (let o = -1; o >= -3; o--) {
    const pw = computeWindow(monthly, o, today);
    const h = await spendByCategory(pw.startKey, pw.endKey, Number(s.salary) || 0);
    if (h.count === 0) continue;
    histMonths++;
    for (const [k, v] of Object.entries(h.byCat)) history[k] = (history[k] || 0) + v;
  }
  const salary = Number(s.salary) || 0;
  const obligations = (s.obligations || []).reduce((t: number, o: any) => t + (Number(o.amount) || 0), 0);
  const categories = Object.entries(cats).map(([key, c]: [string, any]) => ({
    key, name: c.label, limit: r0(Number(c.limit) || 0), spent_this_cycle: r0(cur.byCat[key] || 0),
    avg_previous_months: histMonths ? r0((history[key] || 0) / histMonths) : null,
  }));
  const claimRows = await db().sql<{ data: any }>`
    SELECT data FROM transactions WHERE NOT deleted AND data->>'kind' = 'claim' AND data->>'status' = 'open'`;
  const openClaims = claimRows.map(({ data: c }) => ({ issuer: c.issuer, amount: Number(c.amount), due: c.dueDate || null, overdue: !!c.overdue }));
  const owed = openClaims.reduce((t, c) => t + c.amount, 0);
  const top = Object.entries(cur.merchants).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, total]) => ({ name, total: r0(total) }));
  const data = {
    today: now.date, cycle: { from: w.startKey, to: w.endKey, days_left: w.daysLeft },
    monthly_salary: salary, monthly_fixed_obligations: r0(obligations),
    daily_allowance: plan.dailyLimit, weekly_allowance: plan.weeklyLimit,
    spent_this_cycle: r0(cur.spent), fixed_bills_paid_this_cycle: r0(cur.bills), other_deposits_this_cycle: r0(cur.deposits),
    categories, top_merchants_this_cycle: top, months_of_history: histMonths,
    unpaid_bills_and_overdue_amounts: openClaims,
  };
  const overs = categories.filter(c => c.limit && c.spent_this_cycle > c.limit).map(c => c.name);
  const message = `صرفت ${r0(cur.spent).toLocaleString("en-US")} ريال من ${w.startKey.slice(5)}${cur.bills ? ` وسددت التزامات بـ ${r0(cur.bills).toLocaleString("en-US")}` : ""} وباقي ${w.daysLeft} يوم على الراتب.`
    + (overs.length ? ` تجاوزت الحد في: ${overs.join("، ")}.` : " كل الفئات ضمن حدودها.")
    + (openClaims.length ? ` وعليك ${openClaims.length} مطالبات بـ ${r0(owed).toLocaleString("en-US")} ريال.` : "");
  const prompt = `You are a careful personal budget advisor for a user in Saudi Arabia (currency SAR).
Using ONLY the data below, propose realistic MONTHLY limits for each spending category, plus a daily and weekly allowance.
Rules:
- Total of category limits + daily_allowance*30 + weekly_allowance*4 + monthly_fixed_obligations must not exceed monthly_salary, and should leave at least 10% for savings when possible.
- Base each limit on actual spending (spent_this_cycle and avg_previous_months); cut where the user overspends, never below what essentials need.
- unpaid_bills_and_overdue_amounts must be paid from this cycle: leave room for them (overdue ones first).
- Keep category keys exactly as given. Use whole numbers.
Reply with JSON only, no other text:
{"limits": {"<category key>": <number>, ...}, "daily_allowance": <number>, "weekly_allowance": <number>, "notes": "<one or two short sentences in Arabic explaining the main changes>"}
DATA:
${JSON.stringify(data)}`;
  return { message, prompt };
}

async function budgets(reply: unknown, apply: boolean) {
  const o = typeof reply === "object" && reply ? reply as any : extractJson(reply);
  if (!o || typeof o !== "object" || typeof o.limits !== "object" || !o.limits) {
    return json({ status: "invalid", message: "ما فهمت رد المساعد. شغّل الاختصار مرة ثانية." }, 422);
  }
  const { s, plan, cats } = await loadSettings();
  const salary = Number(s.salary) || 0;
  const cap = Math.max(salary, 1000);
  const changes: string[] = [];
  const newCats: Record<string, any> = JSON.parse(JSON.stringify(cats));
  for (const [key, raw] of Object.entries(o.limits)) {
    if (!newCats[key]) continue;
    const v = Math.round(Number(raw));
    if (!Number.isFinite(v) || v < 0 || v > cap) continue;
    if (v !== Number(newCats[key].limit)) changes.push(`${newCats[key].label}: ${r0(newCats[key].limit)} ← ${v}`);
    newCats[key].limit = v;
  }
  const newPlan = { ...plan };
  for (const [field, label, max] of [["daily_allowance", "المصروف اليومي", 2000], ["weekly_allowance", "الأسبوعي", 10000]] as const) {
    const v = Math.round(Number(o[field]));
    const key = field === "daily_allowance" ? "dailyLimit" : "weeklyLimit";
    if (Number.isFinite(v) && v > 0 && v <= max && v !== Number(plan[key])) {
      changes.push(`${label}: ${plan[key]} ← ${v}`);
      newPlan[key] = v;
    }
  }
  const notes = typeof o.notes === "string" ? o.notes.replace(/[<>]/g, "").slice(0, 300) : "";
  if (!changes.length) return json({ status: "nochange", message: "ميزانيتك مناسبة، ما فيه تغييرات مقترحة." + (notes ? "\n" + notes : "") });
  if (!apply) return json({ status: "preview", message: `التغييرات المقترحة:\n${changes.join("\n")}${notes ? "\n\n" + notes : ""}` });

  const data = { ...s, categoryBudgets: newCats, plan: { ...(s.plan || {}), dailyLimit: newPlan.dailyLimit, weeklyLimit: newPlan.weeklyLimit } };
  await db().sql`
    INSERT INTO settings (id, data, updated_at, seq) VALUES (1, ${JSON.stringify(data)}::jsonb, ${Date.now()}, nextval('change_seq'))
    ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, seq = EXCLUDED.seq`;
  return json({ status: "applied", message: `تم تحديث ${changes.length} حدود في ميزانيتك.` });
}

export default async (req: Request, context: Context) => {
  const owner = await getOwner();
  if (!(await tokenMatches(req, context.params, owner?.siri_hash, "x-siri-token"))) {
    return json({ status: "unauthorized", message: "رابط Siri غير صحيح. جهّزه من التطبيق." }, 401);
  }
  const action = context.params?.action;
  if (action === "summary" && req.method === "GET") return json(await summary());
  if (action === "budgets" && req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    return budgets(body.ai ?? body, new URL(req.url).searchParams.get("apply") === "1");
  }
  return json({ status: "not_found" }, 404);
};

export const config: Config = {
  path: "/api/siri/:token/:action",
  method: ["GET", "POST"],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
