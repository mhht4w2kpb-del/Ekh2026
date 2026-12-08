import type { Config } from "@netlify/functions";
import Anthropic from "@anthropic-ai/sdk";
import { db, isOwner, unauthorized, json, randomToken, riyadhNow, extractJson } from "../lib/auth.mts";

// Investment advisor team for the Saudi market. The page runs the steps in order so each call
// stays under the 60 s function limit:
//   POST {action:"start", input}      -> {id}           (checks the daily limit, saves the portfolio snapshot)
//   POST {action:"research", id}      -> {research}     researcher with web search: prices, results, news
//   POST {action:"analysts", id}      -> {analysts}     fundamental, technical, risk & budget (in parallel)
//   POST {action:"lead", id}          -> {lead}         team lead: recommendations as JSON
//   GET  ?id=<id> | (no id)           -> one run | the last 10 runs
// Not licensed investment advice: every result carries that warning.
const MODEL = "claude-opus-5-5";
const DAILY_CAP = Number(process.env.ADVISOR_DAILY_CAP || 3);

const RESEARCHER = `You are the research analyst of a small investment team covering the Saudi stock market (Tadawul / TASI).
Use web search to gather current, factual data. For each holding (and any stock named in the user's question):
latest price in SAR with its date, 52-week range, 1-month and year-to-date change, P/E, dividend yield,
headline of the latest quarterly results, notable news from the last 3 months, analyst consensus if published,
and whether it appears on common Shariah-compliant lists (Al Rajhi, Albilad). Add one line on the TASI index trend.
Keep it compact: one short block per stock, numbers first, and name the source site for each number.
Prefer the most recent pages and state the date of every price; if the newest price you find is older than 7 days, say so clearly.
If something is not found, write "غير متوفر" — never guess numbers. Write in Arabic (tickers and numbers in Latin digits).`;

const ROLES: Record<string, string> = {
  fundamental: `أنت المحلل الأساسي في فريق استثمار. من بيانات الباحث فقط: قيّم كل سهم من ناحية التقييم (مكرر الربحية مقارنة بالقطاع)، نمو الأرباح، التوزيعات، وقوة المركز المالي. اختم كل سهم بحكم قصير: جذاب / عادل / مكلف.`,
  technical: `أنت المحلل الفني في فريق استثمار. من بيانات الباحث فقط (السعر، نطاق 52 أسبوع، أداء الشهر ومنذ بداية السنة، اتجاه تاسي): صف الزخم والاتجاه وأين السعر من نطاقه. لا تخترع مستويات دعم ومقاومة غير مذكورة. اختم كل سهم بحكم: صاعد / عرضي / هابط.`,
  risk: `أنت مدير المخاطر والميزانية في فريق استثمار. انظر لتركّز المحفظة، حجم كل مركز من إجمالي الثروة، وتذبذب الأسهم، ووضع المستثمر المالي (المطالبات المتأخرة، الديون، صندوق الطوارئ، الادخار الشهري). قاعدتك: سداد الديون والمطالبات المتأخرة وتكوين طوارئ تكفي 3 أشهر مصاريف تسبق أي زيادة في المخاطرة. اختم بحد أقصى مقترح للمبلغ الذي يضيفه للأسهم شهرياً.`,
};

const LEAD = `أنت رئيس فريق الاستثمار. اجمع آراء الباحث والمحللين الثلاثة في توصية واحدة متماسكة للمستثمر، بالعربي الواضح.
- لكل سهم: إجراء واحد من القائمة، وسبب في جملتين، ودرجة ثقة.
- رتّب الأولويات المالية للمستثمر (مثل سداد متأخرات قبل الشراء) إذا كانت مهمة.
- استخرج آخر سعر وجده الباحث لكل سهم مع تاريخه، ولا تكتب سعراً غير موجود في بياناته.
- إذا اختلف المحللون فاذكر ذلك.`;

const LEAD_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "recommendations", "priorities", "prices"],
  properties: {
    summary: { type: "string" },
    recommendations: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["symbol", "name", "action", "reason", "confidence"],
        properties: {
          symbol: { type: "string" }, name: { type: "string" },
          action: { type: "string", enum: ["زيادة", "احتفاظ", "تخفيف", "بيع", "مراقبة", "لا تشتري الآن", "شراء"] },
          reason: { type: "string" },
          confidence: { type: "string", enum: ["منخفضة", "متوسطة", "عالية"] },
        },
      },
    },
    priorities: { type: "array", items: { type: "string" } },
    prices: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["symbol", "price", "asOf"], properties: { symbol: { type: "string" }, price: { type: "number" }, asOf: { type: "string" } } },
    },
  },
};

const DISCLAIMER = "هذا تحليل آلي للمعلومات العامة وليس توصية استثمارية مرخصة من هيئة السوق المالية. القرار والمسؤولية عليك، وراجع مستشاراً مرخصاً قبل القرارات الكبيرة.";

const textOf = (m: Anthropic.Message) => m.content.filter(b => b.type === "text").map(b => (b as Anthropic.TextBlock).text).join("").trim();

function snapshot(input: any) {
  return JSON.stringify({ اليوم: riyadhNow().date, ...input });
}

export async function research(client: Anthropic, input: any) {
  const started = Date.now();
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: `${RESEARCHER}\n\nبيانات المحفظة وسؤال المستثمر:\n${snapshot(input)}` }];
  let msg: Anthropic.Message | null = null;
  for (let i = 0; i < 3; i++) {
    msg = await client.messages.create({
      model: MODEL, max_tokens: 6000, output_config: { effort: "low" },
      tools: [{
        type: "web_search_20260209", name: "web_search", max_uses: 3,
        allowed_domains: ["argaam.com", "saudiexchange.sa", "mubasher.info", "aleqt.com", "tradingview.com", "investing.com", "marketscreener.com"],
        user_location: { type: "approximate", country: "SA", timezone: "Asia/Riyadh" },
      } as any],
      messages,
    });
    if (msg.stop_reason !== "pause_turn" || Date.now() - started > 40_000) break;
    messages.push({ role: "assistant", content: msg.content });
  }
  if (!msg) throw new Error("no response");
  if (msg.stop_reason === "refusal") throw new Error("refusal");
  return textOf(msg) || "غير متوفر";
}

export async function analyst(client: Anthropic, role: string, input: any, researchText: string) {
  const msg = await client.messages.create({
    model: MODEL, max_tokens: 2500, output_config: { effort: "low" },
    messages: [{ role: "user", content: `${ROLES[role]}\nاكتب بنقاط قصيرة، حتى 180 كلمة.\n\nبيانات المستثمر:\n${snapshot(input)}\n\nتقرير الباحث:\n${researchText}` }],
  });
  return msg.stop_reason === "refusal" ? "اعتذر المحلل عن الرد." : textOf(msg);
}

export async function lead(client: Anthropic, input: any, result: any) {
  const msg = await client.messages.create({
    model: MODEL, max_tokens: 4000, output_config: { effort: "medium", format: { type: "json_schema", schema: LEAD_SCHEMA } } as any,
    messages: [{ role: "user", content: `${LEAD}\n\nبيانات المستثمر:\n${snapshot(input)}\n\nتقرير الباحث:\n${result.research}\n\nالمحلل الأساسي:\n${result.analysts?.fundamental}\n\nالمحلل الفني:\n${result.analysts?.technical}\n\nمدير المخاطر والميزانية:\n${result.analysts?.risk}` }],
  });
  if (msg.stop_reason === "refusal") throw new Error("refusal");
  const parsed = extractJson(textOf(msg));
  if (!parsed) throw new Error("lead_format");
  return { ...parsed, disclaimer: DISCLAIMER };
}

export default async (req: Request) => {
  if (!(await isOwner(req))) return unauthorized();
  const sql = db().sql;
  if (req.method === "GET") {
    const id = new URL(req.url).searchParams.get("id");
    if (id) {
      const rows = await sql`SELECT id, status, input, result, error, created_at FROM advisor_runs WHERE id = ${id}`;
      return rows.length ? json(rows[0]) : json({ error: "not_found" }, 404);
    }
    return json({ runs: await sql`SELECT id, status, result, error, created_at FROM advisor_runs ORDER BY created_at DESC LIMIT 10` });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const body = await req.json().catch(() => ({} as any));

  if (body.action === "start") {
    const input = body.input && typeof body.input === "object" ? body.input : null;
    if (!input) return json({ error: "bad_input" }, 400);
    const text = JSON.stringify(input);
    if (text.length > 20_000) return json({ error: "too_large" }, 413);
    const [{ n }] = await sql<{ n: number }>`SELECT COUNT(*)::int AS n FROM advisor_runs WHERE created_at > NOW() - INTERVAL '24 hours'`;
    if (n >= DAILY_CAP) return json({ error: "daily_cap", message: `وصلت حد ${DAILY_CAP} تحليلات في اليوم.` }, 429);
    const id = "adv_" + Date.now().toString(36) + "_" + randomToken(4);
    await sql`INSERT INTO advisor_runs (id, status, input) VALUES (${id}, 'started', ${text}::jsonb)`;
    return json({ id });
  }

  // ADVISOR_FAKE=1 is only for local tests of the page: canned replies, no AI calls.
  const fake = process.env.ADVISOR_FAKE === "1";
  if (!fake && !process.env.ANTHROPIC_BASE_URL && !process.env.ANTHROPIC_API_KEY) return json({ error: "gateway_inactive" }, 503);
  const rows = await sql<{ input: any; result: any; status: string }>`SELECT input, result, status FROM advisor_runs WHERE id = ${String(body.id || "")}`;
  if (!rows.length) return json({ error: "not_found" }, 404);
  const { input, result } = rows[0];
  const client = new Anthropic();
  const save = async (status: string, r: any, error: string | null = null) =>
    sql`UPDATE advisor_runs SET status = ${status}, result = ${JSON.stringify(r)}::jsonb, error = ${error} WHERE id = ${String(body.id)}`;

  if (fake) {
    const sym = input?.المحافظ?.[0]?.الأسهم?.[0]?.symbol || "2222";
    const r = body.action === "research" ? { ...result, research: `${sym}: السعر 25.10 ر.س (2026-11-24، argaam.com)` }
      : body.action === "analysts" ? { ...result, analysts: { fundamental: "تقييم عادل", technical: "عرضي", risk: "سدّد المتأخرات أولاً" } }
      : { ...result, lead: { summary: "ملخص تجريبي", priorities: ["سداد قسط STC المتأخر"], recommendations: [{ symbol: sym, name: "تجربة", action: "احتفاظ", reason: "سبب تجريبي", confidence: "متوسطة" }], prices: [{ symbol: sym, price: 25.1, asOf: "2026-11-24" }], disclaimer: DISCLAIMER } };
    await save(body.action === "lead" ? "done" : "step", r);
    const key = body.action === "analysts" ? "analysts" : body.action;
    return json({ [key]: r[key] });
  }
  try {
    if (body.action === "research") {
      const r = { ...result, research: await research(client, input) };
      await save("researched", r);
      return json({ research: r.research });
    }
    if (body.action === "analysts") {
      if (!result.research) return json({ error: "research_first" }, 409);
      const [fundamental, technical, risk] = await Promise.all(["fundamental", "technical", "risk"].map(role => analyst(client, role, input, result.research)));
      const r = { ...result, analysts: { fundamental, technical, risk } };
      await save("analysed", r);
      return json({ analysts: r.analysts });
    }
    if (body.action === "lead") {
      if (!result.analysts) return json({ error: "analysts_first" }, 409);
      const r = { ...result, lead: await lead(client, input, result) };
      await save("done", r);
      return json({ lead: r.lead });
    }
    return json({ error: "unknown_action" }, 400);
  } catch (e) {
    const code = e instanceof Anthropic.RateLimitError ? "rate_limited" : e instanceof Anthropic.APIConnectionError ? "upstream_connection" : e instanceof Anthropic.APIError ? `upstream_${e.status}` : String((e as Error)?.message || "failed").slice(0, 60);
    await save("error", result, code);
    return json({ error: code }, e instanceof Anthropic.RateLimitError ? 429 : 502);
  }
};

export const config: Config = {
  path: "/api/advisor",
  method: ["GET", "POST"],
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
