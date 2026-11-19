import { createFileRoute } from "@tanstack/react-router";
import { handleBotUpdate } from "@/lib/mtp/admin.server";
import { requestOrigin, webhookAllowed } from "@/lib/mtp/telegram.server";

// Telegram is answered at once and each update is handled in the background, at most 40 at a time.
// A slow database can no longer make Telegram wait, time out or send the same message again.
const MAX_PARALLEL = 40;
let running = 0;
const waiting: Array<() => void> = [];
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
          void runLimited(async () => {
            try {
              await handleBotUpdate(update as Parameters<typeof handleBotUpdate>[0], origin);
            } catch (err) {
              console.error("[mtp] bot update failed", err);
            }
          });
        } catch (err) {
          console.error("[mtp] bot update failed", err);
        }
        return Response.json({ ok: true });
      },
    },
  },
});
