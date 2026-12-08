import { getDatabase } from "@netlify/database";

let _db: ReturnType<typeof getDatabase> | undefined;
export const db = () => (_db ??= getDatabase());

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, "0")).join("");
}

export function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function randomToken(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
}

export type OwnerRow = { key_hash: string; recovery_hash: string; inbox_hash: string | null; siri_hash: string | null };

export async function getOwner(): Promise<OwnerRow | null> {
  const rows = await db().sql<OwnerRow>`SELECT key_hash, recovery_hash, inbox_hash, siri_hash FROM owner WHERE id = 1`;
  return rows[0] ?? null;
}

export function ownerKeyFrom(req: Request): string {
  return (req.headers.get("x-budget-key") || "").trim();
}

export async function isOwner(req: Request, owner?: OwnerRow | null): Promise<boolean> {
  const key = ownerKeyFrom(req);
  if (key.length < 20 || key.length > 200) return false;
  const o = owner === undefined ? await getOwner() : owner;
  return !!o && safeEqual(await sha256(key), o.key_hash);
}

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
export const unauthorized = () => json({ error: "unauthorized", message: "مفتاح الربط غير صحيح" }, 401);

// Riyadh has no DST: UTC+3 all year.
export function riyadhNow(): { date: string; hour: number } {
  const d = new Date(Date.now() + 3 * 3600_000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}

/** Checks a token from the URL path (or a header) against one of the owner's token hashes. */
export async function tokenMatches(req: Request, params: Record<string, string> | undefined, hash: string | null | undefined, header: string): Promise<boolean> {
  const token = (params?.token || req.headers.get(header) || "").trim();
  return !!hash && token.length >= 20 && token.length <= 200 && safeEqual(await sha256(token), hash);
}

/** Pull the first JSON object out of a model reply (it may wrap it in prose or ``` fences). */
export function extractJson(text: unknown): any {
  const s = String(text ?? "");
  const start = s.indexOf("{"), end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}
