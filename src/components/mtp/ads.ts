import type { AdsView } from "@/lib/mtp/types";

/**
 * Ads in the mini app, the same way as Holder Miner. An ad ONLY plays when the user taps a button:
 *   Claim + Withdraw — the AdsGram Reward block first, the action happens after the ad;
 *   Wallet tab       — the AdsGram Interstitial block, at most once per X minutes (/setwalletad).
 * No ad when the app opens, no ad right after another ad, no coins for watching ads (so no Reward URL is needed).
 * The admin picks the network with /adsmode: adsgram · monetag · both (AdsGram first, Monetag only when AdsGram has no ad).
 * Nothing here can block the app: every step has a time limit, and no ad / a failed ad just lets the action go on.
 */

export type AdResult = "watched" | "skipped" | "none";
export type AdSource = "adsgram" | "monetag";

type AdsgramResult = { done?: boolean; error?: boolean; state?: string; description?: string };
type AdsgramController = { show: () => Promise<AdsgramResult>; destroy?: () => void };

declare global {
  interface Window {
    Adsgram?: { init: (opts: { blockId: string; debug?: boolean }) => AdsgramController };
  }
}

const ADSGRAM_SDK = "https://sad.adsgram.ai/js/sad.min.js";
const MONETAG_SDK = "https://libtl.com/sdk.js";
const WALLET_AD_KEY = "kingy_wallet_ad_at";
/** No Wallet ad within this time after any other ad (never two ads in a row). */
const AD_AFTER_AD_MS = 60_000;
let lastAdAt = 0;

const scripts = new Map<string, Promise<void>>();

function loadScript(src: string, attrs: Record<string, string> = {}, key = src): Promise<void> {
  const known = scripts.get(key);
  if (known) return known;
  const p = new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src;
    el.async = true;
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    const timer = window.setTimeout(() => reject(new Error("ad script timeout")), 8000);
    el.onload = () => {
      window.clearTimeout(timer);
      resolve();
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("ad script blocked"));
    };
    document.head.appendChild(el);
  });
  // A failed load can be tried again next time.
  p.catch(() => scripts.delete(key));
  scripts.set(key, p);
  return p;
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((resolve) => window.setTimeout(() => resolve(fallback), ms))]);
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

async function adsgramShow(blockId: string): Promise<AdResult> {
  if (!blockId) return "none";
  try {
    await loadScript(ADSGRAM_SDK);
    const controller = window.Adsgram?.init({ blockId });
    if (!controller) return "none";
    const res = await controller.show();
    return res?.done ? "watched" : "skipped";
  } catch (err) {
    // AdsGram rejects with { error: false } when the user closed the ad early, { error: true } when
    // there was no ad or it failed.
    const e = err as AdsgramResult | undefined;
    if (e && typeof e === "object" && e.error === false) return "skipped";
    return "none";
  }
}

async function monetagShow(zone: string): Promise<AdResult> {
  if (!zone) return "none";
  const fnName = `show_${zone}`;
  try {
    await loadScript(MONETAG_SDK, { "data-zone": zone, "data-sdk": fnName }, `monetag:${zone}`);
    let fn = (window as unknown as Record<string, unknown>)[fnName];
    for (let i = 0; i < 15 && typeof fn !== "function"; i++) {
      await sleep(200);
      fn = (window as unknown as Record<string, unknown>)[fnName];
    }
    if (typeof fn !== "function") return "none";
    await (fn as () => Promise<unknown>)();
    return "watched";
  } catch {
    return "none";
  }
}

/** Order to try the networks in: AdsGram first, Monetag only as the backup. */
function nextOrder(ads: AdsView, block: string): AdSource[] {
  const order: AdSource[] = [];
  if (block) order.push("adsgram");
  if (ads.monetagZone) order.push("monetag");
  return order;
}

// How long to wait for one network before giving up on it. AdsGram is given less time so that, when it
// gets stuck, Monetag can still play. (A rewarded video is normally 15–30 seconds.)
const REWARD_WAIT_MS = { adsgram: 75_000, monetag: 120_000 } as const;
const WALLET_WAIT_MS = { adsgram: 45_000, monetag: 60_000 } as const;

/** True when a Claim / Withdraw tap should show an ad first. */
export function actionAdOn(ads: AdsView | undefined): boolean {
  return Boolean(ads?.enabled && (ads.rewardBlock || ads.monetagZone));
}

/**
 * Reward ad before Claim / Withdraw.
 *   "go"      — the ad was watched, or there was no ad / it failed: do the action;
 *   "skipped" — the user closed the ad early: do NOT do the action (he can tap again).
 */
export async function showActionAd(ads: AdsView): Promise<"go" | "skipped"> {
  if (!actionAdOn(ads)) return "go";
  const run = async (): Promise<"go" | "skipped"> => {
    for (const source of nextOrder(ads, ads.rewardBlock)) {
      const play = source === "adsgram" ? adsgramShow(ads.rewardBlock) : monetagShow(ads.monetagZone);
      const result = await withTimeout(play, REWARD_WAIT_MS[source], "none" as AdResult);
      if (result === "watched") {
        lastAdAt = Date.now();
        return "go";
      }
      if (result === "skipped") {
        lastAdAt = Date.now();
        return "skipped";
      }
    }
    return "go";
  };
  return withTimeout(run(), 200_000, "go" as const);
}

function lastWalletAd(): number {
  try {
    return Number(window.localStorage.getItem(WALLET_AD_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** True when opening the Wallet should show an ad now. */
export function walletAdDue(ads: AdsView | undefined): boolean {
  if (!ads?.enabled || ads.walletCooldownMin < 0) return false;
  if (!ads.walletBlock && !ads.monetagZone) return false;
  if (Date.now() - lastAdAt < AD_AFTER_AD_MS) return false;
  return Date.now() - lastWalletAd() >= ads.walletCooldownMin * 60_000;
}

/** Ad before the Wallet opens. Always finishes (at most ~2 minutes), whatever happens with the ad. */
export async function showWalletAd(ads: AdsView): Promise<void> {
  const run = async () => {
    let result: AdResult = "none";
    for (const source of nextOrder(ads, ads.walletBlock)) {
      const play = source === "adsgram" ? adsgramShow(ads.walletBlock) : monetagShow(ads.monetagZone);
      result = await withTimeout(play, WALLET_WAIT_MS[source], "none" as AdResult);
      if (result !== "none") break;
    }
    if (result !== "none") {
      lastAdAt = Date.now();
      try {
        window.localStorage.setItem(WALLET_AD_KEY, String(Date.now()));
      } catch {
        /* storage not available: the ad may show again sooner, nothing breaks */
      }
    }
  };
  await withTimeout(run(), 110_000, undefined);
}
