import { Loader2, MessageCircle, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ADMIN_CONTACT_URL, APP_NAME } from "@/lib/mtp/config";
import {
  bootstrapMiner,
  checkChannelFn,
  claimDailyFn,
  claimFn,
  claimPendingReferralsFn,
  claimSquadCommissionFn,
  completeTaskFn,
  connectWalletFn,
  disconnectWalletFn,
  getMinerState,
  startMiningFn,
  startTaskFn,
  withdrawFn,
} from "@/lib/mtp/functions";
import type { BootResult, MinerView, TaskDef } from "@/lib/mtp/types";
import { actionAdOn, showActionAd, showWalletAd, walletAdDue } from "./ads";
import { BoostView } from "./boost-view";
import { LOGO_SRC } from "./brand-logo";
import { JoinGate } from "./join-gate";
import { LevelUpOverlay } from "./level-up-overlay";
import { MaintenanceScreen } from "./maintenance-screen";
import { MineView } from "./mine-view";
import { RgbBackground } from "./rgb-background";
import { SoundToggle } from "./sound-toggle";
import { SplashScreen } from "./splash-screen";
import { SquadView } from "./squad-view";
import { TabBar, type TabId } from "./tab-bar";
import { TasksView } from "./tasks-view";
import { TelegramOnly } from "./telegram-only";
import { openExternal, waitForTelegram } from "./telegram";
import type { LevelUpDetail } from "./notify-diff";
import { useViewNotifications } from "./use-notifications";
import { WalletView } from "./wallet-view";

function initialTab(): TabId {
  if (typeof window === "undefined") return "mine";
  const requested = new URLSearchParams(window.location.search).get("tab");
  return requested === "squad" || requested === "wallet" || requested === "tasks" || requested === "boost"
    ? requested
    : "mine";
}

export function AppShell({ initial }: { initial: BootResult }) {
  const [tab, setTab] = useState<TabId>(initialTab);
  const [boot, setBoot] = useState<BootResult>(initial);
  const [busy, setBusy] = useState(false);
  const [booting, setBooting] = useState(initial.access !== "ok");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // How many times the whole 3-try cycle below has failed in a row. A brand-new user's very first
  // open does more work (creating their miner record) and can lose the race against a slow database
  // round trip once in a while — this should not leave them stuck on a dead "Could not connect"
  // screen until they notice and tap the button. So instead of stopping there, a failed cycle quietly
  // schedules one more cycle on its own; most of the time the next one just goes through and the app
  // opens with no action needed. It stops doing that on its own after MAX_AUTO_RETRIES cycles (the
  // person is probably actually offline by then), but the manual "Try again" button always works and
  // resets this counter.
  const autoRetries = useRef(0);
  const MAX_AUTO_RETRIES = 6;
  const AUTO_RETRY_DELAY_MS = 5_000;

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const run = async () => {
      await waitForTelegram();
      const tg = window.Telegram?.WebApp;
      tg?.ready();
      tg?.expand();
      tg?.setHeaderColor("#08090b");
      tg?.setBackgroundColor("#08090b");
      const data = {
        initData: tg?.initData || undefined,
        startParam:
          tg?.initDataUnsafe?.start_param ||
          params.get("startapp") ||
          params.get("ref") ||
          undefined,
        name: tg?.initDataUnsafe?.user?.first_name,
      };
      // Each try is limited to 18 seconds and a failed try is repeated, so the loading screen can
      // never wait forever on one slow or lost request. 18s, not something shorter, because the
      // database connection this talks to can itself take up to 15s to pick a server when it has to
      // reconnect (serverSelectionTimeoutMS in store.server.ts) — giving up here any sooner than that
      // abandoned perfectly good requests mid-flight on the server before they had a chance to finish
      // (visible server-side as a flood of "AbortError: This operation was aborted" in the logs), which
      // just wasted the attempt and made the "stuck on Try again" problem worse, not better.
      for (let i = 0; i < 3 && !cancelled; i++) {
        try {
          const next = await Promise.race([
            bootstrapMiner({ data }),
            new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("timeout")), 18_000)),
          ]);
          if (!cancelled) {
            autoRetries.current = 0;
            setBoot(next);
            setFailed(false);
            setBooting(false);
          }
          return;
        } catch {
          if (i < 2) await new Promise<void>((resolve) => window.setTimeout(resolve, 1200 * (i + 1)));
        }
      }
      if (cancelled) return;
      setFailed(true);
      setBooting(false);
      if (autoRetries.current < MAX_AUTO_RETRIES) {
        autoRetries.current += 1;
        window.setTimeout(() => {
          if (!cancelled) setAttempt((n) => n + 1);
        }, AUTO_RETRY_DELAY_MS);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retryBoot = () => {
    autoRetries.current = 0;
    setFailed(false);
    setBooting(true);
    setSlow(false);
    setAttempt((n) => n + 1);
  };

  const view = boot.access === "ok" ? boot.view : null;
  // The admin can hide the Tasks section (/hidetasks). Nobody can stay on it while it is hidden.
  const tasksHidden = Boolean(view?.tasksHidden);
  const activeTab: TabId = tasksHidden && tab === "tasks" ? "mine" : tab;
  const [levelUp, setLevelUp] = useState<LevelUpDetail | null>(null);
  useViewNotifications(view, setLevelUp);

  // The loading screen never hangs silently: after 3.5 seconds it offers a retry.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (view) return;
    const id = window.setTimeout(() => setSlow(true), 3500);
    return () => window.clearTimeout(id);
  }, [view, attempt]);

  // Refresh every 25 seconds, only while the app is on screen, and right away when it comes back.
  useEffect(() => {
    if (!view) return;
    const refresh = () => {
      if (document.hidden) return;
      getMinerState()
        .then((next) => {
          if (next.access === "ok") setBoot(next);
        })
        .catch(() => undefined);
    };
    const id = window.setInterval(refresh, 25_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [view?.miner.id]);

  // Withdraw notice: hidden until the user taps Request withdrawal. Then the page scrolls up and the
  // notice appears and shakes. It repeats on every tap and nothing is sent to the server.
  const [shakeKey, setShakeKey] = useState(0);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const noticeTimer = useRef<number | undefined>(undefined);
  const scroller = useRef<HTMLDivElement | null>(null);
  const pingWithdrawNotice = () => {
    setNoticeOpen(true);
    scroller.current?.scrollTo({ top: 0, behavior: "smooth" });
    window.scrollTo({ top: 0, behavior: "smooth" });
    window.setTimeout(() => setShakeKey((k) => k + 1), 420);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNoticeOpen(false), 9000);
  };
  useEffect(() => {
    setNoticeOpen(false); // leaving the Wallet tab hides it again
  }, [tab]);

  // Ads (like Holder Miner): only when the user taps Claim, Withdraw or the Wallet tab. One at a time.
  // adShowing = an ad is loading/playing (a small "Loading ad…" pill shows).
  const [adShowing, setAdShowing] = useState(false);
  const adLock = useRef(false);

  async function run(action: () => Promise<MinerView>) {
    setBusy(true);
    try {
      const next = await action();
      setBoot({ access: "ok", view: next });
      return next;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
      throw err;
    } finally {
      setBusy(false);
    }
  }

  if (boot.access === "telegram_required" && !booting && !failed) {
    return <TelegramOnly />;
  }
  if (!view) {
    return <SplashScreen slow={slow} failed={failed} onRetry={retryBoot} />;
  }
  if (view.maintenance) {
    return <MaintenanceScreen text={view.maintenance.text} />;
  }

  const gated = view.channels.length > 0 && !view.channelMember;

  // Opening the Wallet may show an ad first (at most once per X minutes, set by the admin). The Wallet
  // always opens afterwards, also when there was no ad or it failed.
  const goTab = (id: TabId) => {
    if (id === "wallet" && activeTab !== "wallet" && walletAdDue(view.ads)) {
      if (adLock.current) return;
      adLock.current = true;
      setAdShowing(true);
      void showWalletAd(view.ads).finally(() => {
        adLock.current = false;
        setAdShowing(false);
        setTab("wallet");
      });
      return;
    }
    setTab(id);
  };

  // Claim / Withdraw: the reward ad plays first, then the action. No ad or a failed ad = the action
  // still happens. Closing the ad early = nothing happens, the user can tap again.
  const withAd = async (action: () => Promise<MinerView>) => {
    if (adLock.current || busy) return;
    if (!actionAdOn(view.ads)) {
      await run(action).catch(() => undefined);
      return;
    }
    adLock.current = true;
    setAdShowing(true);
    let go: "go" | "skipped" = "go";
    try {
      go = await showActionAd(view.ads);
    } finally {
      adLock.current = false;
      setAdShowing(false);
    }
    if (go === "skipped") {
      toast.error("Watch the whole ad to continue.");
      return;
    }
    await run(action).catch(() => undefined);
  };

  return (
    <div className="relative flex min-h-svh justify-center">
      <RgbBackground />
      <div className="relative z-10 flex min-h-svh w-full max-w-[430px] flex-col">
        <div className="app-glass rgb-line rgb-line-bottom sticky top-0 z-30 flex items-center gap-3 border-b border-line px-4 pb-2.5 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <img
            src={LOGO_SRC}
            alt=""
            width={36}
            height={36}
            className="size-9 object-contain"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <p className="rgb-text font-display text-sm font-bold tracking-tight">{APP_NAME}</p>
              {view.verifiedBadge ? (
                <span className="flex items-center gap-0.5 text-[11px] font-medium text-mint">
                  <ShieldCheck className="size-3" />
                  Verified
                </span>
              ) : view.verifyEnabled ? (
                <button
                  type="button"
                  className="flex items-center gap-0.5 rounded bg-warn/15 px-1.5 py-0.5 text-[10px] font-medium text-warn"
                  onClick={() => {
                    setTab("wallet");
                    window.setTimeout(
                      () => document.getElementById("verify-card")?.scrollIntoView({ behavior: "smooth" }),
                      150,
                    );
                  }}
                >
                  <ShieldAlert className="size-3" />
                  Unverified
                </button>
              ) : null}
              {view.nftHolds > 0 ? (
                <span className="rounded bg-mint/15 px-1.5 py-0.5 text-[10px] font-medium text-mint">
                  NFT Holder
                </span>
              ) : null}
            </div>
            <p className="truncate text-[11px] text-muted">{view.miner.name}</p>
          </div>
          <SoundToggle />
          {view.contactHidden ? null : (
            <button
              type="button"
              aria-label="Contact Admin"
              className="flex size-8 items-center justify-center rounded-md bg-elevated text-muted hover:text-fg"
              onClick={() => openExternal(ADMIN_CONTACT_URL)}
            >
              <MessageCircle className="size-4" />
            </button>
          )}
          <span className="rounded-md bg-elevated px-2 py-1 text-[11px] font-semibold tabular-nums text-accent shadow-border">
            Lv {view.miner.level}
          </span>
        </div>

        {tab === "wallet" && view.withdrawNotice && noticeOpen ? (
          <div
            id="withdraw-notice"
            key={shakeKey}
            role="alert"
            className={`mx-4 mt-3 rounded-xl border border-gold/40 bg-gold/10 px-4 py-3 text-center text-[14px] font-semibold leading-snug text-gold ${shakeKey > 0 ? "notice-shake" : ""}`}
          >
            {view.withdrawNotice}
          </div>
        ) : null}

        <div ref={scroller} className="flex-1 overflow-y-auto">
          {activeTab === "mine" ? (
            <MineView
              view={view}
              busy={busy}
              onConnected={(address, provider) =>
                void run(() => connectWalletFn({ data: { address, provider } }))
              }
              onDisconnected={() => void run(() => disconnectWalletFn())}
              onStart={() => void run(() => startMiningFn())}
              onClaim={() => void withAd(() => claimFn())}
            />
          ) : null}
          {activeTab === "boost" ? (
            <BoostView
              view={view}
              busy={busy}
              onView={(next) => setBoot({ access: "ok", view: next })}
              onShowAchievement={setLevelUp}
            />
          ) : null}
          {activeTab === "tasks" ? (
            <TasksView
              view={view}
              busy={busy}
              onOpenTask={(task: TaskDef) => {
                void startTaskFn({ data: { taskId: task.id } })
                  .then((next) => setBoot({ access: "ok", view: next }))
                  .catch(() => undefined);
              }}
              onComplete={(taskId) => void run(() => completeTaskFn({ data: { taskId } }))}
              onDaily={() => void run(() => claimDailyFn())}
            />
          ) : null}
          {activeTab === "squad" ? (
            <SquadView
              view={view}
              busy={busy}
              onClaimReferrals={() => void run(() => claimPendingReferralsFn())}
              onClaimCommission={() => void run(() => claimSquadCommissionFn())}
            />
          ) : null}
          {activeTab === "wallet" ? (
            <WalletView
              view={view}
              busy={busy}
              onConnected={(address, provider) =>
                void run(() => connectWalletFn({ data: { address, provider } }))
              }
              onDisconnected={() => void run(() => disconnectWalletFn())}
              onWithdraw={(amount) => void withAd(() => withdrawFn({ data: { amount } }))}
              onBlocked={pingWithdrawNotice}
              onView={(next) => setBoot({ access: "ok", view: next })}
            />
          ) : null}
        </div>

        <TabBar value={activeTab} onChange={goTab} hideTasks={tasksHidden} />
      </div>

      {gated ? (
        <JoinGate
          channels={view.channels}
          busy={busy}
          onCheck={async () => {
            try {
              const next = await run(() => checkChannelFn());
              return next.channelMember;
            } catch {
              return false;
            }
          }}
        />
      ) : null}

      {adShowing ? (
        <div className="pointer-events-none fixed inset-x-0 top-[max(4.5rem,calc(env(safe-area-inset-top)+4rem))] z-40 flex justify-center">
          <span className="flex items-center gap-2 rounded-full border border-white/10 bg-black/80 px-4 py-2 text-[12px] font-semibold text-fg shadow-lg backdrop-blur">
            <Loader2 className="size-4 animate-spin text-accent" />
            Loading ad…
          </span>
        </div>
      ) : null}

      {levelUp ? <LevelUpOverlay detail={levelUp} onClose={() => setLevelUp(null)} /> : null}
    </div>
  );
}
