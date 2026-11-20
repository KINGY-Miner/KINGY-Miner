import type { TonConnectUI } from "@tonconnect/ui";

let instance: Promise<TonConnectUI> | null = null;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One shared TonConnect instance for the whole app (wallet button + deposits). */
export function getTonUi(): Promise<TonConnectUI> {
  if (!instance) {
    const created = import("@tonconnect/ui").then(async (mod) => {
      const ui = new mod.TonConnectUI({
        manifestUrl: `${window.location.origin}/tonconnect-manifest.json`,
      });
      // TonConnect restores a previously connected wallet in the background; `ui.connected` stays
      // false until that finishes. Without this wait, an action started right after the Mini App
      // opens (tapping Buy, Hold, Deposit, or Verify) could wrongly see "no wallet" and show
      // "Reconnect your wallet" even though the wallet is in fact already connected. A 3s safety
      // limit keeps this from ever hanging if the SDK does not resolve it.
      const restored = (ui as unknown as { connectionRestored?: Promise<unknown> }).connectionRestored;
      if (restored) await Promise.race([restored, sleep(3_000)]).catch(() => undefined);
      return ui;
    });
    created.catch(() => {
      instance = null;
    });
    instance = created;
  }
  return instance;
}
