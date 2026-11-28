import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Secret part of the AdsGram Reward URL. It is made from a secret the server already has, so no new
 * setting is needed, and it stays the same after every restart and update.
 */
export function adsCallbackKey(): string {
  const secret = process.env.MTP_SESSION_SECRET || process.env.WEBHOOK_SECRET || process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
  if (!secret) return "";
  return createHmac("sha256", secret).update("kingy-adsgram-reward-v1").digest("hex").slice(0, 32);
}

export function adsKeyOk(given: string | null): boolean {
  const key = adsCallbackKey();
  if (!key || !given || given.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(key));
}

/** The Reward URL to paste into the AdsGram reward block ([userId] is filled in by AdsGram). */
export function adsRewardUrl(origin: string): string {
  const base = (process.env.WEBAPP_URL || origin).replace(/\/+$/, "");
  return `${base}/api/adsgram?uid=[userId]&key=${adsCallbackKey()}`;
}
