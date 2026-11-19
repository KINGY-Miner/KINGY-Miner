import type { CSSProperties, ReactNode } from "react";
import { Power } from "lucide-react";
import { Button } from "@/components/ui/button";
import { APP_NAME, TOKEN_SYMBOL } from "@/lib/mtp/config";
import type { MinerView } from "@/lib/mtp/types";
import { formatThs, formatUsd } from "@/lib/utils";
import { LOGO_SRC } from "./brand-logo";
import { LiveAmount } from "./live-amount";
import { TonWalletButton } from "./ton-wallet-button";

export function MineView({
  view,
  busy,
  onConnected,
  onDisconnected,
  onStart,
  onClaim,
}: {
  view: MinerView;
  busy: boolean;
  onConnected: (address: string, provider: string) => void;
  onDisconnected: () => void;
  onStart: () => void;
  onClaim: () => void;
}) {
  const { miner } = view;
  const canClaim = miner.unclaimed > 0.0001 || miner.mining;
  const progress = view.nextLevel
    ? miner.mining
      ? Math.min(1, miner.pool / Math.max(1, view.nextLevel.hold))
      : 0
    : 1;
  return (
    <section className="flex flex-col gap-4 px-4 pb-5 pt-2">
      <header className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-[0.18em] text-subtle">
            {TOKEN_SYMBOL} · Pool
          </p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight">
            <span className="tabular-nums">
              {miner.pool.toLocaleString("en-US", { maximumFractionDigits: 2 })}
            </span>
            <span className="ml-1 text-lg text-muted">{TOKEN_SYMBOL}</span>
          </h1>
          <p className="mt-1 text-sm text-muted">{formatUsd(miner.pool, view.usdPrice)}</p>
        </div>
        <span className="rounded-lg bg-elevated px-2.5 py-1.5 text-[11px] tabular-nums text-accent shadow-border">
          Lv {miner.level}
        </span>
      </header>

      <div className="relative overflow-hidden rounded-2xl bg-surface px-4 py-3 shadow-border">
        <div className="mtp-rig-wash pointer-events-none absolute inset-0" />
        <div className="relative flex flex-col items-center">
          <div className="relative flex h-44 w-full items-center justify-center">
            <span
              aria-hidden="true"
              className={
                "pointer-events-none absolute size-44 rounded-full bg-[radial-gradient(circle,rgba(79,157,255,0.28),rgba(255,77,121,0.1)_52%,transparent_70%)] " +
                (miner.mining ? "mtp-live" : "opacity-40")
              }
            />
            <span
              aria-hidden="true"
              className={"kb-orbit " + (miner.mining ? "" : "[animation-play-state:paused]")}
              style={{ "--c": "#3dffa0", "--spd": "7s", width: 150, height: 150 } as CSSProperties}
            >
              <i />
            </span>
            <span
              aria-hidden="true"
              className={"kb-orbit " + (miner.mining ? "" : "[animation-play-state:paused]")}
              style={{ "--c": "#ff4d79", "--spd": "11s", width: 176, height: 176, animationDirection: "reverse" } as CSSProperties}
            >
              <i />
            </span>
            <img
              src={LOGO_SRC}
              alt={APP_NAME}
              width={256}
              height={256}
              className="relative z-10 size-28 object-contain"
            />
          </div>
          <div className="mt-1 flex items-center gap-2 text-xs text-muted">
            <span className={miner.mining ? "text-mint" : "text-subtle"}>
              {miner.mining ? "Mining" : "Offline"}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatThs(view.ths)}</span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Stat
          label="Unclaimed"
          value={
            <LiveAmount
              base={view.unclaimed}
              rate={view.ratePerSecond}
              since={miner.lastAccruedAt}
              active={miner.mining}
            />
          }
          hint={TOKEN_SYMBOL}
        />
        <Stat label="Peak Level" value={view.peakLevel} hint="all-time high" />
        <Stat label="Hashrate" value={formatThs(view.ths)} hint={miner.mining ? "live" : "idle"} />
        <Stat
          label="Network"
          value={view.networkMiners.toLocaleString()}
          hint={`${formatThs(view.networkThs)} pool`}
        />
      </div>

      {view.nextLevel ? (
        <div className="rounded-xl bg-surface px-3 py-3 shadow-border">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>
              {miner.mining
                ? `Next ${view.nextLevel.name}`
                : "Connect a wallet and start the starter rig — free, no deposit."}
            </span>
            {miner.mining ? (
              <span className="tabular-nums">
                {Math.min(miner.pool, view.nextLevel.hold).toFixed(1)}/{view.nextLevel.hold}
              </span>
            ) : null}
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated">
            <div
              className="h-full rounded-full bg-mint transition-[width] duration-300"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        {!miner.wallet ? (
          <TonWalletButton
            busy={busy}
            onConnected={onConnected}
            onDisconnected={onDisconnected}
          />
        ) : !miner.mining ? (
          <Button size="lg" onClick={onStart} disabled={busy} className="w-full">
            <Power className="size-4" />
            Start mining
          </Button>
        ) : (
          <Button size="lg" variant="mint" onClick={onClaim} disabled={busy || !canClaim} className="w-full">
            Claim {TOKEN_SYMBOL}
          </Button>
        )}
      </div>
    </section>
  );
}

function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint: string;
}) {
  return (
    <div className="rounded-xl bg-surface px-3 py-3 shadow-border">
      <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-subtle">{label}</p>
      <p className="mt-1 font-display text-lg font-semibold tabular-nums text-fg">{value}</p>
      <p className="text-[11px] text-muted">{hint}</p>
    </div>
  );
}
