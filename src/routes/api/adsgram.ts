import { createFileRoute } from "@tanstack/react-router";
import { adsKeyOk } from "@/lib/mtp/ads-key.server";
import { payAdFromCallback } from "@/lib/mtp/engine.server";

/**
 * AdsGram Reward URL: GET /api/adsgram?uid=<telegram user id>&key=<secret>
 * AdsGram's server calls it after a user watched a rewarded ad to the end; the user gets the reward
 * here, so it can not be faked from the app. Get the full URL in the bot with /ads.
 */
async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!adsKeyOk(url.searchParams.get("key"))) {
    return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  const raw = url.searchParams.get("uid") || url.searchParams.get("userid") || url.searchParams.get("userId") || "";
  const telegramId = Number(raw);
  if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
    return Response.json({ ok: false, error: "bad user" }, { status: 400 });
  }
  try {
    const result = await payAdFromCallback(telegramId);
    console.log(`[mtp] adsgram reward ${telegramId}: ${result}`);
    return Response.json({ ok: true, result });
  } catch (err) {
    console.error("[mtp] adsgram reward failed", err);
    return Response.json({ ok: false }, { status: 500 });
  }
}

export const Route = createFileRoute("/api/adsgram")({
  server: {
    handlers: {
      GET: ({ request }) => handle(request),
      POST: ({ request }) => handle(request),
    },
  },
});
