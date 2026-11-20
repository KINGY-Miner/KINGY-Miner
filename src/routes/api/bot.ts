import { createFileRoute } from "@tanstack/react-router";
import { handleBotUpdate } from "@/lib/mtp/admin.server";
import { requestOrigin, telegramCall, webhookAllowed } from "@/lib/mtp/telegram.server";

// Telegram is answered at once and each update is handled in the background, at most 40 at a time.
// A slow database can no longer make Telegram wait, time out or send the same message again.
const MAX_PARALLEL = 40;
let running = 0;
const waiting: Array<() => void> = [];
// Updates already taken (Telegram may deliver one again): ignored for 10 minutes.
const seen = new Map<number, number>();
function firstTime(id: number | undefined): boolean {
  if (typeof id !== "number") return true;
  const now = Date.now();
  if (seen.has(id)) return false;
  seen.set(id, now);
  if (seen.size > 5000) {
    for (const [key, at] of seen) {
      if (now - at > 600_000) seen.delete(key);
      else break;
    }
  }
  return true;
}

// Errors worth another try: a slow or lost database or network connection, not a bug.
const TRANSIENT = /Mongo(Network|ServerSelection|Server|Pool)|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|timed out|timeout|aborted|fetch failed|socket|connection/i;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Upd = { message?: { text?: string; chat?: { id: number } }; callback_query?: { id?: string } };

/** Handles an update; if the database or network hiccups it tries again (up to 3 times). */
async function handleWithRetry(update: unknown, origin: string): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const started = Date.now();
    try {
      await handleBotUpdate(update as Parameters<typeof handleBotUpdate>[0], origin);
      return;
    } catch (err) {
      const text = `${err instanceof Error ? `${err.name} ${err.message}` : String(err)}`;
      // Only a quick, transient failure is repeated: a long job (bulk send) is never started twice.
      const retry = attempt < 3 && TRANSIENT.test(text) && Date.now() - started < 10_000;
      console.error(`[mtp] bot update failed (try ${attempt}/3)${retry ? ", retrying" : ""}:`, err);
      if (retry) {
        await sleep(800 * attempt * attempt);
        continue;
      }
      // Gave up: tell the person so they can send the command again.
      const u = update as Upd;
      const chatId = u.message?.chat?.id;
      if (chatId && u.message?.text?.startsWith("/")) {
        await telegramCall("sendMessage", {
          chat_id: chatId,
          text: "⚠️ The server was busy and could not finish that. Please send the command again.",
        });
      }
      return;
    }
  }
}

async function runLimited(job: () => Promise<void>): Promise<void> {
  if (running >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    await job();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

export const Route = createFileRoute("/api/bot")({
  server: {
    handlers: {
      GET: async () =>
        Response.json({
          ok: true,
          bot: Boolean(process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN),
          mongo: Boolean(process.env.MONGODB_URI),
          name: "KINGY Miner",
        }),
      POST: async ({ request }) => {
        if (!webhookAllowed(request, "WEBHOOK_SECRET")) {
          return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
        }
        const token = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
        if (!token) {
          return Response.json({ ok: false, error: "BOT_TOKEN missing" }, { status: 503 });
        }
        let update: unknown;
        try {
          update = await request.json();
        } catch {
          return Response.json({ ok: false }, { status: 400 });
        }
        const origin = requestOrigin(request);
        try {
          const u = update as {
            update_id?: number;
            message?: { text?: string };
            callback_query?: unknown;
            channel_post?: unknown;
          };
          const kind = u.message ? "message" : u.callback_query ? "callback_query" : u.channel_post ? "channel_post" : "other";
          const text = u.message?.text?.startsWith("/") ? u.message.text.split(/\s+/)[0] : "";
          console.log(`[mtp] bot update ${u.update_id ?? "?"} ${kind} ${text}`.trim());
          if (firstTime(u.update_id)) void runLimited(() => handleWithRetry(update, origin));
        } catch (err) {
          console.error("[mtp] bot update failed", err);
        }
        return Response.json({ ok: true });
      },
    },
  },
});
