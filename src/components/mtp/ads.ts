import type { AdsView } from "@/lib/mtp/types";

/**
 * Ads in the mini app. The admin picks the network with /adsmode:
 *   adsgram — only AdsGram · monetag — only Monetag
 *   both    — AdsGram ALWAYS plays first; only when AdsGram has no ad, fails or gets stuck, Monetag plays.
 * A network that is not in use arrives with an empty id and is skipped.
 * Nothing here can block the app: every step has a time limit, and a failed ad just means "no ad".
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
function nextOrder(ads: AdsView): AdSource[] {
  const order: AdSource[] = [];
  if (ads.rewardBlock || ads.walletBlock) order.push("adsgram");
  if (ads.monetagZone) order.push("monetag");
  return order;
}

// How long to wait for one network before giving up on it. AdsGram is given less time so that, when it
// gets stuck, Monetag can still play. (A rewarded video is normally 15–30 seconds.)
const REWARD_WAIT_MS = { adsgram: 75_000, monetag: 180_000 } as const;
const WALLET_WAIT_MS = { adsgram: 45_000, monetag: 60_000 } as const;

/** Rewarded ad for the Tasks "Watch ad" card. */
export async function showRewardAd(ads: AdsView): Promise<{ result: AdResult; source: AdSource | null }> {
  let skipped: AdSource | null = null;
  for (const source of nextOrder(ads)) {
    const play = source === "adsgram" ? adsgramShow(ads.rewardBlock) : monetagShow(ads.monetagZone);
    const result = await withTimeout(play, REWARD_WAIT_MS[source], "none" as AdResult);
    if (result === "watched") return { result, source };
    // The user closed it early: do not start a second ad, just say so.
    if (result === "skipped") {
      skipped = source;
      break;
    }
  }
  return skipped ? { result: "skipped", source: skipped } : { result: "none", source: null };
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
  return Date.now() - lastWalletAd() >= ads.walletCooldownMin * 60_000;
}

/** Ad before the Wallet opens. Always finishes (at most ~2 minutes), whatever happens with the ad. */
export async function showWalletAd(ads: AdsView): Promise<void> {
  const run = async () => {
    let result: AdResult = "none";
    for (const source of nextOrder(ads)) {
      const play = source === "adsgram" ? adsgramShow(ads.walletBlock) : monetagShow(ads.monetagZone);
      result = await withTimeout(play, WALLET_WAIT_MS[source], "none" as AdResult);
      if (result !== "none") break;
    }
    if (result !== "none") {
      try {
        window.localStorage.setItem(WALLET_AD_KEY, String(Date.now()));
      } catch {
        /* storage not available: the ad may show again sooner, nothing breaks */
      }
    }
  };
  await withTimeout(run(), 110_000, undefined);
}

// ---- Automatic ad after the app opens ----
// One ad per app open, X seconds after the Mini App was opened (/setopenad). It uses the same
// interstitial as the Wallet (AdsGram first, Monetag as backup) and also counts as the Wallet ad,
// so opening the Wallet right after it does not show a second ad.
let openAdDone = false;

/** True while the automatic "app opened" ad has not played yet in this app session. */
export function openAdDue(ads: AdsView | undefined): boolean {
  if (openAdDone || !ads?.enabled) return false;
  if (!((ads.openAdSec ?? 0) > 0)) return false;
  return Boolean(ads.walletBlock || ads.monetagZone);
}

/** Plays the automatic ad (once per app session). */
export async function showOpenAd(ads: AdsView): Promise<void> {
  if (openAdDone) return;
  openAdDone = true;
  await showWalletAd(ads);
}

/** Marks the automatic ad as done without playing it (e.g. another ad is already on screen). */
export function skipOpenAd(): void {
  openAdDone = true;
}
