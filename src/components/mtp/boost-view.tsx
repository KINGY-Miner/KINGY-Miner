import { ChevronDown, Lock, Medal, Zap } from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { LEVELS, TOKEN_SYMBOL } from "@/lib/mtp/config";
import type { LevelUpDetail } from "./notify-diff";
import type { MinerView } from "@/lib/mtp/types";
import { cn, formatMtp, formatThs, formatUsd } from "@/lib/utils";
import { EarningsChart } from "./earnings-chart";
import { LevelDetailSheet } from "./level-detail-sheet";

const TIER = ["#ff3b6b", "#2bff88", "#3d9bff"] as const;
const GAUGE_R = 74;
const GAUGE_C = 2 * Math.PI * GAUGE_R;

export function BoostView({
  view,
  busy,
  onView,
  onShowAchievement,
}: {
  view: MinerView;
  busy: boolean;
  onView: (view: MinerView) => void;
  onShowAchievement: (detail: LevelUpDetail) => void;
}) {
  const { miner } = view;
  const PAGE = 15;
  const startLevel = Math.max(1, miner.level);
  const [visible, setVisible] = useState(() => Math.min(LEVELS.length - 1, startLevel + PAGE));
  const [showFullChart, setShowFullChart] = useState(false);
  const [selectedLevel, setSelectedLevel] = useState<number | null>(null);
  const atPeak = view.peakLevel <= miner.level;
  const span = Math.max(1, (view.nextLevel?.hold ?? view.currentLevelHold) - view.currentLevelHold);
  const progressPct = view.nextLevel
    ? Math.min(100, Math.max(0, ((miner.pool - view.currentLevelHold) / span) * 100))
    : 100;
  const gaugeOffset = GAUGE_C * (1 - progressPct / 100);
  return (
    <section className="flex flex-col gap-5 px-4 pb-6 pt-3">
      <header>
        <h1 className="rgb-text inline-block font-display text-2xl font-bold tracking-tight">Boost</h1>
        <p className="mt-1 text-sm text-muted">
          Your {TOKEN_SYMBOL} pool balance sets your mining level automatically — no staking step.
        </p>
      </header>

      {/* Reactor: a ring gauge for the level, with the stats around it. */}
      <div className="card-pro relative overflow-hidden p-4">
        <div className="mtp-rig-wash pointer-events-none absolute inset-0" />
        <div className="relative flex flex-col items-center">
          <div className="relative size-[200px]">
            <svg viewBox="0 0 200 200" className="absolute inset-0 size-full -rotate-90" aria-hidden="true">
              <defs>
                <linearGradient id="kb-gauge" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#ff3b6b" />
                  <stop offset="50%" stopColor="#2bff88" />
                  <stop offset="100%" stopColor="#3d9bff" />
                </linearGradient>
              </defs>
              <circle cx="100" cy="100" r={GAUGE_R} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="12" />
              <circle
                cx="100"
                cy="100"
                r={GAUGE_R}
                fill="none"
                stroke="url(#kb-gauge)"
                strokeWidth="12"
                strokeLinecap="round"
                strokeDasharray={GAUGE_C}
                strokeDashoffset={gaugeOffset}
                style={{ transition: "stroke-dashoffset 0.6s ease-out" }}
              />
            </svg>
            <svg viewBox="0 0 200 200" className={cn("absolute inset-0 size-full", miner.mining && "kb-gauge-spin")} aria-hidden="true">
              <circle cx="100" cy="100" r="94" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="1.5" strokeDasharray="2 9" />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-subtle">Level</p>
              <p className="rgb-text font-display text-[52px] font-bold leading-none tabular-nums">{miner.level}</p>
              <p className="mt-1 text-[11px] text-muted">
                {view.nextLevel ? `${Math.round(progressPct)}% to Lv ${view.nextLevel.level}` : "Max level reached"}
              </p>
            </div>
          </div>

          {atPeak ? (
            <span className="mt-1 flex items-center gap-1 rounded-full bg-mint/15 px-2.5 py-0.5 text-[11px] font-medium text-mint">
              <Medal className="size-3" />
              All-time high
            </span>
          ) : null}

          <div className="mt-4 grid w-full grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-bg/60 px-2 py-2 shadow-border">
              <p className="text-[10px] uppercase tracking-[0.14em] text-subtle">Pool</p>
              <p className="mt-0.5 text-sm font-semibold tabular-nums">{formatMtp(miner.pool, 0)}</p>
            </div>
            <div className="rounded-xl bg-bg/60 px-2 py-2 shadow-border">
              <p className="text-[10px] uppercase tracking-[0.14em] text-subtle">Peak</p>
              <p className="mt-0.5 text-sm font-semibold tabular-nums">Lv {view.peakLevel}</p>
            </div>
            <div className="rounded-xl bg-bg/60 px-2 py-2 shadow-border">
              <p className="text-[10px] uppercase tracking-[0.14em] text-subtle">Today</p>
              <p className={cn("mt-0.5 text-sm font-semibold tabular-nums", view.todayEarnings > 0 ? "text-mint" : "text-fg")}>
                {view.todayEarnings > 0 ? "+" : ""}
                {formatMtp(view.todayEarnings, 1)}
              </p>
            </div>
          </div>
        </div>

        <div className="relative mt-4">
          <EarningsChart series={view.earningsSeries} compact={!showFullChart} />
        </div>
        <button
          type="button"
          className="relative mt-2 flex w-full items-center justify-center gap-1 text-xs font-medium text-accent"
          onClick={() => setShowFullChart((v) => !v)}
        >
          {showFullChart ? "Hide full PNL chart" : "Tap to view full PNL chart"}
          <ChevronDown className={cn("size-3.5 transition-transform", showFullChart && "rotate-180")} />
        </button>
      </div>

      {/* Level ladder: climb the RGB line from your level upwards. */}
      <div>
        <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-subtle">Level ladder</p>
        <ol className="kb-ladder flex flex-col gap-3">
          {LEVELS.filter((row) => row.level >= startLevel && row.level <= visible).map((row) => {
            const current = miner.level === row.level;
            const isNext = row.level === miner.level + 1;
            const needed = Math.max(0, Math.round((row.hold - miner.pool) * 1e6) / 1e6);
            const color = TIER[row.level % 3]!;
            return (
              <li key={row.level} className="relative">
                <button
                  type="button"
                  onClick={() => setSelectedLevel(row.level)}
                  className="flex w-full items-center gap-3 text-left"
                  style={{ "--c": color } as CSSProperties}
                >
                  <span
                    className={cn(
                      "relative z-10 flex size-11 shrink-0 items-center justify-center rounded-full border-2 bg-bg font-display text-sm font-bold tabular-nums",
                      (current || isNext) && "kb-node-live",
                      !current && !isNext && "opacity-60",
                    )}
                    style={{
                      borderColor: color,
                      color: current ? "#05060a" : color,
                      background: current ? color : undefined,
                    }}
                  >
                    {row.level}
                  </span>
                  <span
                    className={cn(
                      "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-2xl p-3 shadow-border",
                      current ? "bg-elevated" : "bg-surface",
                      !current && !isNext && "opacity-75",
                    )}
                    style={current ? { boxShadow: `0 0 0 1.5px ${color}` } : undefined}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{row.name}</span>
                      <span className="mt-0.5 block text-[11px] text-muted">
                        {formatUsd(row.hold, view.usdPrice)} · <span className="tabular-nums text-fg">{formatThs(row.ths)}</span>
                      </span>
                    </span>
                    {current ? (
                      <span className="flex shrink-0 items-center gap-1 rounded-lg bg-mint/15 px-2 py-1 text-[11px] font-medium text-mint">
                        <Zap className="size-3" />
                        Active
                      </span>
                    ) : isNext ? (
                      <span className="flex shrink-0 items-center gap-1 rounded-lg bg-accent px-2 py-1 text-[11px] font-semibold text-accent-fg">
                        <Zap className="size-3" />
                        {needed > 0 ? `Need ${formatMtp(needed, 0)}` : "Ready"}
                      </span>
                    ) : (
                      <span className="flex shrink-0 items-center gap-1 rounded-lg bg-bg px-2 py-1 text-[11px] text-subtle">
                        <Lock className="size-3" />
                        {formatMtp(row.hold, 0)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {selectedLevel ? (
        <LevelDetailSheet
          level={selectedLevel}
          view={view}
          busy={busy}
          onView={onView}
          onClose={() => setSelectedLevel(null)}
          onShowAchievement={onShowAchievement}
        />
      ) : null}

      {visible < LEVELS.length - 1 ? (
        <Button
          variant="secondary"
          className="w-full"
          onClick={() => setVisible((v) => Math.min(LEVELS.length - 1, v + PAGE))}
        >
          Show More · Lv {visible + 1}–{Math.min(LEVELS.length - 1, visible + PAGE)}
        </Button>
      ) : null}

    </section>
  );
}
