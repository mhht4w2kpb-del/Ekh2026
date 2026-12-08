import type { Config } from "@netlify/functions";
import { db, getOwner, isOwner, json, unauthorized } from "../lib/auth.mts";
import { normMerchant } from "../../public/js/rules.mjs";

// Shared shop categories. Other copies of the app run on other sites, so the public routes allow
// cross-origin calls; nothing here reveals anything about the owner.
// GET  /api/merchants                         -> { items: [{ norm, name, category }] } approved, for every copy
// POST /api/merchants { items: [{name, category}] } -> someone shares the categories they chose (name + category only)
// GET  /api/merchants?review=1        (owner) -> { items: [...] } waiting for review
// POST /api/merchants { action: "approve"|"reject", norm, category } (owner)
const CATEGORIES = new Set(["coffee", "delivery", "shopping", "bnpl", "car", "other"]);
const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, x-budget-key" };
const reply = (data: unknown, status = 200) => {
  const r = json(data, status);
  for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
  return r;
};
const cleanName = (s: unknown) => String(s ?? "").replace(/[<>\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);

export default async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const sql = db().sql;
  const url = new URL(req.url);

  if (req.method === "GET") {
    if (url.searchParams.get("review")) {
      const owner = await getOwner();
      if (!(await isOwner(req, owner))) return unauthorized();
      const rows = await sql<{ norm: string; name: string; category: string; votes: number; last_at: string }>`
        SELECT norm, name, category, votes, last_at FROM merchant_suggestions WHERE status = 'pending' ORDER BY votes DESC, last_at DESC LIMIT 200`;
      return reply({ items: rows });
    }
    const rows = await sql<{ norm: string; name: string; category: string }>`
      SELECT DISTINCT ON (norm) norm, name, category FROM merchant_suggestions WHERE status = 'approved' ORDER BY norm, votes DESC`;
    const r = reply({ items: rows });
    r.headers.set("cache-control", "public, max-age=3600");
    return r;
  }
  if (req.method !== "POST") return reply({ error: "method" }, 405);

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  if (body.action === "approve" || body.action === "reject") {
    const owner = await getOwner();
    if (!(await isOwner(req, owner))) return unauthorized();
    const norm = String(body.norm || ""), category = String(body.category || "");
    // approving one category for a shop rejects the other suggestions for the same shop
    if (body.action === "approve") {
      await sql`UPDATE merchant_suggestions SET status = 'rejected' WHERE norm = ${norm} AND category <> ${category} AND status = 'pending'`;
    }
    await sql`UPDATE merchant_suggestions SET status = ${body.action === "approve" ? "approved" : "rejected"} WHERE norm = ${norm} AND category = ${category}`;
    return reply({ ok: true });
  }

  // a share from someone's copy: only names and categories, capped and validated
  const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
  let saved = 0;
  for (const it of items) {
    const name = cleanName((it as any)?.name), category = String((it as any)?.category || "");
    const norm = normMerchant(name);
    if (!name || norm.length < 2 || !CATEGORIES.has(category)) continue;
    await sql`
      INSERT INTO merchant_suggestions (norm, category, name) VALUES (${norm}, ${category}, ${name})
      ON CONFLICT (norm, category) DO UPDATE SET votes = merchant_suggestions.votes + 1, last_at = NOW()`;
    saved++;
  }
  return reply({ ok: true, saved });
};

export const config: Config = {
  path: "/api/merchants",
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
