import type { Config } from "@netlify/functions";
import Anthropic from "@anthropic-ai/sdk";
import { db, isOwner, unauthorized, riyadhNow } from "../lib/auth.mts";

// Budget assistant through Netlify AI Gateway (no API key needed on credit-based plans).
// POST /api/assistant
//   { mode: "chat",  messages: [{role, content}] }                 -> streamed plain text
//   { mode: "parse", prompt: string, images?: [{media_type, data}] } -> { text }
const MODEL = "claude-opus-5-5";
// Hard daily ceiling so a leaked key or a stuck loop cannot drain the Netlify credits.
const DAILY_CAP = Number(process.env.ASSISTANT_DAILY_CAP || 60);

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!(await isOwner(req))) return unauthorized();
  if (!process.env.ANTHROPIC_BASE_URL && !process.env.ANTHROPIC_API_KEY) {
    return Response.json({ error: "gateway_inactive" }, { status: 503 });
  }
  const body = await req.json().catch(() => null);
  if (!body) return Response.json({ error: "bad body" }, { status: 400 });
  const [usage] = await db().sql<{ calls: number }>`
    INSERT INTO assistant_usage (day, calls) VALUES (${riyadhNow().date}, 1)
    ON CONFLICT (day) DO UPDATE SET calls = assistant_usage.calls + 1 RETURNING calls`;
  if (usage && usage.calls > DAILY_CAP) return Response.json({ error: "daily_cap" }, { status: 429 });
  const client = new Anthropic();

  try {
    if (body.mode === "parse") {
      const content: Anthropic.ContentBlockParam[] = [];
      const images = Array.isArray(body.images) ? body.images.slice(0, 5) : [];
      for (const im of images) {
        if (!/^image\/(png|jpeg|webp|gif)$/.test(im?.media_type) || typeof im?.data !== "string") continue;
        content.push({ type: "image", source: { type: "base64", media_type: im.media_type, data: im.data } });
      }
      content.push({ type: "text", text: String(body.prompt || "").slice(0, 20000) });
      const msg = await client.messages.create({
        model: MODEL,
        max_tokens: 8000,
        output_config: { effort: "low" },
        messages: [{ role: "user", content }],
      });
      if (msg.stop_reason === "refusal") return Response.json({ error: "refusal" }, { status: 422 });
      const text = msg.content.filter(b => b.type === "text").map(b => (b as Anthropic.TextBlock).text).join("");
      return Response.json({ text });
    }

    // chat: stream text deltas back as plain text
    const messages: Anthropic.MessageParam[] = (Array.isArray(body.messages) ? body.messages : [])
      .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
      .slice(-12)
      .map((m: any) => ({ role: m.role, content: m.content.slice(0, 60000) }));
    if (!messages.length || messages[messages.length - 1].role !== "user") {
      return Response.json({ error: "bad messages" }, { status: 400 });
    }
    const stream = client.messages.stream({
      model: MODEL,
      max_tokens: 4000,
      output_config: { effort: "low" },
      messages,
    });
    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const event of stream) {
            if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
              controller.enqueue(encoder.encode(event.delta.text));
            }
          }
          const final = await stream.finalMessage();
          if (final.stop_reason === "refusal") controller.enqueue(encoder.encode("\n[تعذر الرد على هذا السؤال]"));
        } catch (e) {
          controller.enqueue(encoder.encode("\n[انقطع الرد، جرّب مرة ثانية]"));
        } finally {
          controller.close();
        }
      },
    });
    return new Response(readable, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return Response.json({ error: "rate_limited" }, { status: 429 });
    if (e instanceof Anthropic.APIError) return Response.json({ error: "upstream", status: e.status }, { status: 502 });
    return Response.json({ error: "failed" }, { status: 500 });
  }
};

export const config: Config = {
  path: "/api/assistant",
  method: "POST",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
