import { Trophy, Wallet, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getLevel, MTP_PER_TH_PER_DAY, TOKEN_SYMBOL } from "@/lib/mtp/config";
import { checkDepositFn, prepareLevelUnlockFn } from "@/lib/mtp/functions";
import type { MinerView } from "@/lib/mtp/types";
import { formatMtp, formatThs, formatUsd } from "@/lib/utils";
import type { LevelUpDetail } from "./notify-diff";
import { getTonUi } from "./ton-ui";

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

type Phase = "idle" | "preparing" | "wallet" | "verifying";

/**
 * Bottom sheet shown when a level card is tapped. For the current level it can replay the
 * level-up celebration; for a locked level it drives the same on-chain "top up the pool"
 * flow as a normal deposit, sized to exactly what's needed to reach that level.
 */
export function LevelDetailSheet({
  level,
  view,
  busy,
  onView,
  onClose,
  onShowAchievement,
}: {
  level: number;
  view: MinerView;
  busy: boolean;
  onView: (view: MinerView) => void;
  onClose: () => void;
  onShowAchievement: (detail: LevelUpDetail) => void;
}) {
  const row = getLevel(level);
  const current = view.miner.level === level;
  const needed = Math.max(0, Math.round((row.hold - view.miner.pool) * 1e6) / 1e6);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  function replayAchievement() {
    const prev = getLevel(Math.max(0, level - 1));
    const thsGain = row.ths - prev.ths;
    onShowAchievement({ level, ths: row.ths, thsGain, dailyGain: thsGain * MTP_PER_TH_PER_DAY });
    onClose();
  }

  async function buy() {
    setError("");
    setPhase("preparing");
    let prepared;
    try {
      prepared = await prepareLevelUnlockFn({ data: { level } });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start.";
      setError(message);
      toast.error(message);
      setPhase("idle");
      return;
    }

    setPhase("wallet");
    try {
      const ui = await getTonUi();
      if (!ui.connected) {
        void ui.openModal();
        throw new Error("Reconnect your wallet, then try again.");
      }
      await ui.sendTransaction({ validUntil: prepared.validUntil, messages: prepared.messages });
    } catch (err) {
      const message =
        err instanceof Error && err.message.startsWith("Reconnect")
          ? err.message
          : "Payment was cancelled in your wallet.";
      if (alive.current) {
        setError(message);
        toast.error(message);
        setPhase("idle");
      }
      return;
    }

    if (alive.current) setPhase("verifying");
    const started = Date.now();
    let first = true;
    while (alive.current && Date.now() - started < 180_000) {
      try {
        const result = await checkDepositFn({ data: { id: prepared.id, sent: first } });
        first = false;
        onView(result.view);
        if (result.status === "completed") {
          toast.success(`Level ${level} unlocked!`);
          if (alive.current) {
            const prev = getLevel(Math.max(0, level - 1));
            const thsGain = row.ths - prev.ths;
            onShowAchievement({ level, ths: row.ths, thsGain, dailyGain: thsGain * MTP_PER_TH_PER_DAY });
            onClose();
          }
          return;
        }
      } catch {
        /* keep polling */
      }
      await sleep(5000);
    }
    if (alive.current) {
      const message = "Payment not confirmed yet. If you already paid, check back in a minute.";
      setError(message);
      toast.error(message);
      setPhase("idle");
    }
  }

  const working = phase !== "idle";
  const label =
    phase === "preparing" ? "Preparing…" : phase === "wallet" ? "Confirm in wallet…" : "Waiting…";

  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-bg/70 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        className="relative z-10 rounded-t-3xl bg-surface p-4 shadow-border"
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-elevated" />
        <div className="flex items-center justify-between gap-2">
          <p className="font-display text-xl font-semibold">
            Level {level}
            {current ? (
              <span className="ml-2 rounded-full bg-mint/15 px-2 py-0.5 align-middle text-[11px] font-medium text-mint">
                Active
              </span>
            ) : null}
          </p>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-elevated px-3 py-1.5 text-sm font-semibold tabular-nums">
              {formatUsd(row.hold, view.usdPrice)}
            </span>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="flex size-8 items-center justify-center rounded-full bg-elevated text-muted"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2">
          <Row label="Mining Speed" hint="Hashes per second" value={formatThs(row.ths)} valueClass="text-mint" />
          <Row
            label="Required Holding"
            hint="To unlock this level"
            value={`${formatMtp(row.hold, 0)} ${TOKEN_SYMBOL}`}
            sub={formatUsd(row.hold, view.usdPrice)}
          />
          <Row
            label="Your Assets"
            hint="Pool balance"
            value={`${formatMtp(view.miner.pool, 0)} ${TOKEN_SYMBOL}`}
          />
          <Row
            label="Missing"
            hint="Amount needed to unlock"
            value={`${formatMtp(needed, 0)} ${TOKEN_SYMBOL}`}
            sub={needed > 0 ? formatUsd(needed, view.usdPrice) : undefined}
            valueClass={needed > 0 ? "text-accent" : "text-mint"}
          />
        </div>

        <p className="mt-3 rounded-xl bg-elevated px-3 py-2.5 text-[11px] leading-relaxed text-muted">
          Levels unlock automatically through Proof-of-Holding. Hold {TOKEN_SYMBOL} in your pool
          balance — deposit more, or claim and let it build up.
        </p>

        {error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}

        <div className="mt-4 flex gap-2">
          <Button variant="secondary" className="flex-1" disabled={working} onClick={onClose}>
            Cancel
          </Button>
          {current ? (
            <Button className="flex-1" onClick={replayAchievement}>
              <Trophy className="size-4" />
              Achievement Unlocked
            </Button>
          ) : needed <= 0 ? (
            <Button className="flex-1" disabled>
              Unlocked
            </Button>
          ) : (
            <Button className="flex-1" disabled={busy || working} onClick={() => void buy()}>
              <Wallet className="size-4" />
              {working ? label : "Buy"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({
  label,
  hint,
  value,
  sub,
  valueClass,
}: {
  label: string;
  hint: string;
  value: string;
  sub?: string;
  valueClass?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-elevated px-3 py-2.5">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-[11px] text-muted">{hint}</p>
      </div>
      <div className="text-right">
        <p className={`text-sm font-semibold tabular-nums ${valueClass ?? "text-fg"}`}>{value}</p>
        {sub ? <p className="text-[11px] text-muted">{sub}</p> : null}
      </div>
    </div>
  );
}
