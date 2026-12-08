import type { Config } from "@netlify/functions";
import { db, isOwner, json, unauthorized } from "../lib/auth.mts";

// Two-way sync between the owner's devices.
// POST /api/sync { cursor, settings?: {data, updatedAt}, txs?: [{id, data, updatedAt, deleted}], dropPending?: [id] }
// -> { cursor, settings?, txs: [...changed since cursor], dropped: [local ids that duplicate a server record], pending, more }
// Each record keeps the newest updatedAt, so edits on two devices never wipe each other.
const MAX_TX = 500;
const PAGE = 2000;
type TxIn = { id: string; data: Record<string, unknown> | null; updatedAt: number; deleted?: boolean };

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!(await isOwner(req))) return unauthorized();
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "bad_body" }, 400);
  const sql = db().sql;
  const cursor = Math.max(0, Number(body.cursor) || 0);

  // settings
  const s = body.settings;
  if (s && typeof s === "object" && s.data && typeof s.data === "object") {
    const text = JSON.stringify(s.data);
    if (text.length > 300_000) return json({ error: "settings_too_large" }, 413);
    const updatedAt = Math.floor(Number(s.updatedAt) || Date.now());
    await sql`
      INSERT INTO settings (id, data, updated_at, seq) VALUES (1, ${text}::jsonb, ${updatedAt}, nextval('change_seq'))
      ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at, seq = EXCLUDED.seq
      WHERE settings.updated_at < EXCLUDED.updated_at`;
  }

  // transactions
  const dropped: string[] = [];
  const incoming: TxIn[] = Array.isArray(body.txs) ? body.txs.slice(0, MAX_TX) : [];
  for (const t of incoming) {
    if (!t || typeof t.id !== "string" || !/^[\w-]{4,80}$/.test(t.id)) continue;
    const deleted = !!t.deleted;
    const data = deleted ? null : t.data;
    if (!deleted && (!data || typeof data !== "object")) continue;
    const text = data ? JSON.stringify(data) : null;
    if (text && text.length > 6000) continue;
    const fp = data && typeof data.fp === "string" && data.fp.length <= 64 ? data.fp : null;
    const updatedAt = Math.floor(Number(t.updatedAt) || Date.now());
    if (fp) {
      const dup = await sql`SELECT id FROM transactions WHERE fingerprint = ${fp} AND id <> ${t.id} AND NOT deleted LIMIT 1`;
      if (dup.length) { dropped.push(t.id); continue; }
    }
    await sql`
      INSERT INTO transactions (id, data, updated_at, deleted, seq, fingerprint)
      VALUES (${t.id}, ${text}::jsonb, ${updatedAt}, ${deleted}, nextval('change_seq'), ${deleted ? null : fp})
      ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at,
        deleted = EXCLUDED.deleted, seq = EXCLUDED.seq, fingerprint = EXCLUDED.fingerprint
      WHERE transactions.updated_at < EXCLUDED.updated_at`;
  }

  // reviewed or dismissed inbox messages
  const dropPending: string[] = Array.isArray(body.dropPending) ? body.dropPending.filter((x: unknown) => typeof x === "string").slice(0, 200) : [];
  for (const id of dropPending) await sql`DELETE FROM pending_messages WHERE id = ${id}`;
  await sql`DELETE FROM pending_messages WHERE received_at < NOW() - INTERVAL '30 days'`;

  // changes since the caller's cursor
  const txRows = await sql<{ id: string; data: unknown; updated_at: string; deleted: boolean; seq: string }>`
    SELECT id, data, updated_at, deleted, seq FROM transactions WHERE seq > ${cursor} ORDER BY seq LIMIT ${PAGE}`;
  const setRows = await sql<{ data: unknown; updated_at: string; seq: string }>`
    SELECT data, updated_at, seq FROM settings WHERE id = 1 AND seq > ${cursor}`;
  const pending = await sql<{ id: string; text: string; received_at: string }>`
    SELECT id, text, received_at FROM pending_messages ORDER BY received_at LIMIT 100`;

  let next = cursor;
  for (const r of txRows) next = Math.max(next, Number(r.seq));
  const more = txRows.length === PAGE;
  if (!more) for (const r of setRows) next = Math.max(next, Number(r.seq));

  return json({
    cursor: next,
    more,
    settings: !more && setRows[0] ? { data: setRows[0].data, updatedAt: Number(setRows[0].updated_at) } : null,
    txs: txRows.map(r => ({ id: r.id, data: r.data, updatedAt: Number(r.updated_at), deleted: r.deleted })),
    dropped,
    pending: pending.map(p => ({ id: p.id, text: p.text, receivedAt: p.received_at })),
  });
};

export const config: Config = {
  path: "/api/sync",
  method: "POST",
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
