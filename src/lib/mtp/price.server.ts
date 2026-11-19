import { KINGY_USD, TOKEN_ADDRESS } from "./config";
import { getSettings } from "./store.server";

// KINGY price in USD. Order: price the owner set with /setkingyprice, else the live price from
// TonAPI (cached 5 minutes), else the last good price, else the fallback in config.ts.
let cache: { usd: number; at: number; live: boolean } | null = null;
const TTL_MS = 5 * 60_000;
const RETRY_MS = 60_000;

async function fetchLivePrice(): Promise<number | null> {
  const base = (process.env.TONAPI_URL || "https://tonapi.io").replace(/\/$/, "");
  const headers: Record<string, string> = { accept: "application/json" };
  if (process.env.TONAPI_KEY) headers.authorization = `Bearer ${process.env.TONAPI_KEY}`;
  const res = await fetch(`${base}/v2/rates?tokens=${encodeURIComponent(TOKEN_ADDRESS)}&currencies=usd`, {
    headers,
    signal: AbortSignal.timeout(6_000),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { rates?: Record<string, { prices?: Record<string, number> }> };
  const first = Object.values(json.rates ?? {})[0];
  const usd = first?.prices?.USD ?? first?.prices?.usd;
  return typeof usd === "number" && Number.isFinite(usd) && usd > 0 ? usd : null;
}

export async function getTokenPrice(): Promise<{ usd: number; source: "manual" | "live" | "fallback" }> {
  const manual = (await getSettings()).priceUsd;
  if (typeof manual === "number" && manual > 0) return { usd: manual, source: "manual" };
  const now = Date.now();
  if (cache && now - cache.at < (cache.live ? TTL_MS : RETRY_MS)) {
    return { usd: cache.usd, source: cache.live ? "live" : "fallback" };
  }
  try {
    const live = await fetchLivePrice();
    if (live) {
      cache = { usd: live, at: now, live: true };
      return { usd: live, source: "live" };
    }
  } catch (err) {
    console.error("[mtp] token price unavailable:", err instanceof Error ? err.message : err);
  }
  cache = { usd: cache?.usd ?? KINGY_USD, at: now, live: false };
  return { usd: cache.usd, source: "fallback" };
}

export async function getTokenUsd(): Promise<number> {
  return (await getTokenPrice()).usd;
}
