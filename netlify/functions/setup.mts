import type { Config } from "@netlify/functions";
import { db, getOwner, isOwner, sha256, safeEqual, randomToken, json, unauthorized } from "../lib/auth.mts";

// Owner setup and key management.
// GET  /api/setup                                  -> { claimed, owner, hasInbox }
// POST /api/setup { action: "claim", key, recovery } -> first device claims the app
// POST /api/setup { action: "recover", recovery, newKey } -> new key from the recovery code
// POST /api/setup { action: "rotate", newKey }       (owner) -> replace the key
// POST /api/setup { action: "inbox-token" }          (owner) -> new write-only token for Shortcuts
// POST /api/setup { action: "siri-token" }           (owner) -> new token for Siri / Apple Intelligence shortcuts
// POST /api/setup { action: "wipe" }                 (owner) -> delete every record and the owner
const validKey = (k: unknown) => typeof k === "string" && k.length >= 20 && k.length <= 200;

export default async (req: Request) => {
  const owner = await getOwner();
  if (req.method === "GET") {
    return json({ claimed: !!owner, owner: await isOwner(req, owner), hasInbox: !!owner?.inbox_hash, hasSiri: !!owner?.siri_hash });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const sql = db().sql;

  switch (body.action) {
    case "claim": {
      if (!validKey(body.key) || !validKey(body.recovery)) return json({ error: "bad_key" }, 400);
      const rows = await sql`
        INSERT INTO owner (id, key_hash, recovery_hash)
        VALUES (1, ${await sha256(body.key as string)}, ${await sha256(body.recovery as string)})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
      if (!rows.length) return json({ error: "already_claimed", message: "التطبيق مربوط بجهاز آخر" }, 409);
      return json({ ok: true });
    }
    case "recover": {
      if (!owner || !validKey(body.recovery) || !validKey(body.newKey)) return unauthorized();
      if (!safeEqual(await sha256(body.recovery as string), owner.recovery_hash)) return unauthorized();
      await sql`UPDATE owner SET key_hash = ${await sha256(body.newKey as string)} WHERE id = 1`;
      return json({ ok: true });
    }
    case "rotate": {
      if (!(await isOwner(req, owner))) return unauthorized();
      if (!validKey(body.newKey)) return json({ error: "bad_key" }, 400);
      await sql`UPDATE owner SET key_hash = ${await sha256(body.newKey as string)} WHERE id = 1`;
      return json({ ok: true });
    }
    case "inbox-token": {
      if (!(await isOwner(req, owner))) return unauthorized();
      const token = "in_" + randomToken(24);
      await sql`UPDATE owner SET inbox_hash = ${await sha256(token)} WHERE id = 1`;
      return json({ ok: true, token });
    }
    case "siri-token": {
      if (!(await isOwner(req, owner))) return unauthorized();
      const token = "si_" + randomToken(24);
      await sql`UPDATE owner SET siri_hash = ${await sha256(token)} WHERE id = 1`;
      return json({ ok: true, token });
    }
    case "wipe": {
      if (!(await isOwner(req, owner))) return unauthorized();
      await sql`DELETE FROM transactions`;
      await sql`DELETE FROM settings`;
      await sql`DELETE FROM pending_messages`;
      await sql`DELETE FROM assistant_usage`;
      await sql`DELETE FROM owner`;
      return json({ ok: true });
    }
  }
  return json({ error: "unknown_action" }, 400);
};

export const config: Config = {
  path: "/api/setup",
  method: ["GET", "POST"],
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
