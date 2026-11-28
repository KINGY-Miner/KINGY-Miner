import type { AdsView } from "@/lib/mtp/types";

/**
 * Ads in the mini app. The admin picks the network with /adsmode:
 *   adsgram — only AdsGram · monetag — only Monetag
 *   both    — they take turns; when the one whose turn it is has no ad, the other one plays.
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
const TURN_KEY = "kingy_ad_turn";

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

/** "both" mode: whose turn is it? Flips after every ad so both networks get a share. */
function nextOrder(ads: AdsView): AdSource[] {
  const hasA = Boolean(ads.rewardBlock || ads.walletBlock);
  const hasM = Boolean(ads.monetagZone);
  if (!hasA && !hasM) return [];
  if (!hasM) return ["adsgram"];
  if (!hasA) return ["monetag"];
  let turn = 0;
  try {
    turn = Number(window.localStorage.getItem(TURN_KEY)) || 0;
    window.localStorage.setItem(TURN_KEY, String(turn ? 0 : 1));
  } catch {
    turn = Math.random() < 0.5 ? 0 : 1;
  }
  return turn ? ["monetag", "adsgram"] : ["adsgram", "monetag"];
}

/** Rewarded ad for the Tasks "Watch ad" card. */
export async function showRewardAd(ads: AdsView): Promise<{ result: AdResult; source: AdSource | null }> {
  let skipped: AdSource | null = null;
  for (const source of nextOrder(ads)) {
    const play = source === "adsgram" ? adsgramShow(ads.rewardBlock) : monetagShow(ads.monetagZone);
    const result = await withTimeout(play, 180_000, "none" as AdResult);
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

/** Ad before the Wallet opens. Always finishes (at most ~70s), whatever happens with the ad. */
export async function showWalletAd(ads: AdsView): Promise<void> {
  const run = async () => {
    let result: AdResult = "none";
    for (const source of nextOrder(ads)) {
      result = source === "adsgram" ? await adsgramShow(ads.walletBlock) : await monetagShow(ads.monetagZone);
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
  await withTimeout(run(), 70_000, undefined);
}
