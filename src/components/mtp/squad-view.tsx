import { Copy, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { REFERRAL_BONUS, SQUAD_COMMISSION, TOKEN_SYMBOL } from "@/lib/mtp/config";
import type { MinerView } from "@/lib/mtp/types";
import { formatMtp } from "@/lib/utils";
import { LiveAmount } from "./live-amount";

export function SquadView({
  view,
  busy,
  onClaimReferrals,
  onClaimCommission,
}: {
  view: MinerView;
  busy: boolean;
  onClaimReferrals: () => void;
  onClaimCommission: () => void;
}) {
  const link = view.inviteLink;
  const pendingCount = view.squad.filter((row) => row.pendingClaim).length;
  // The server says "this much, as of this moment"; the counter keeps running from that moment.
  // It is not tied to this screen, so leaving and coming back to the Squad tab never restarts it.
  const hasLiveSquad = view.squadRatePerSecond > 0;
  return (
    <section className="flex flex-col gap-5 px-4 pb-6 pt-3">
      <header>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Squad</h1>
        <p className="mt-1 text-sm text-muted">
          {REFERRAL_BONUS} {TOKEN_SYMBOL} when a friend starts mining — claimed from the Telegram
          notification — plus {SQUAD_COMMISSION * 100}% of their claimed mining for life.
        </p>
      </header>

      <div className="rounded-2xl bg-surface p-4 shadow-border">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">Squad Mining</p>
          <span className="rounded-full bg-mint/15 px-2 py-0.5 text-[11px] font-medium text-mint">
            {SQUAD_COMMISSION * 100}% RATE
          </span>
        </div>
        <p className="mt-1 text-xs text-muted">Real-time {SQUAD_COMMISSION * 100}% commission pool from your friends' mining output.</p>
        <p className="mt-3 text-[11px] uppercase tracking-[0.14em] text-subtle">Squad Commission Pool</p>
        <p className="mt-1 font-display text-2xl font-semibold">
          <LiveAmount
            base={view.commissionUnclaimed}
            rate={view.squadRatePerSecond}
            since={view.commissionAsOf}
            active={hasLiveSquad}
            digits={6}
          />{" "}
          <span className="text-sm font-normal text-muted">{TOKEN_SYMBOL}</span>
        </p>
        <Button
          className="mt-3 w-full"
          disabled={busy}
          onClick={onClaimCommission}
        >
          Claim Squad Commission
        </Button>
      </div>

      <div className="rounded-2xl bg-surface p-4 shadow-border">
        <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-subtle">Invite link</p>
        <p className="mt-2 break-all font-mono text-xs text-fg">{link}</p>
        <Button
          className="mt-3 w-full"
          variant="primary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(link);
              toast.success("Invite link copied");
            } catch {
              toast.error("Could not copy");
            }
          }}
        >
          <Copy className="size-4" />
          Copy link
        </Button>
        <p className="mt-2 text-center font-mono text-xs text-muted">{view.miner.refCode}</p>
      </div>

      {pendingCount > 0 ? (
        <Button className="w-full" disabled={busy} onClick={onClaimReferrals}>
          Claim Squad Reward · {pendingCount} pending
        </Button>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-surface px-3 py-3 shadow-border">
          <p className="text-[11px] uppercase tracking-[0.14em] text-subtle">Squad</p>
          <p className="mt-1 font-display text-xl font-semibold tabular-nums">{view.miner.squadCount}</p>
        </div>
        <div className="rounded-xl bg-surface px-3 py-3 shadow-border">
          <p className="text-[11px] uppercase tracking-[0.14em] text-subtle">Earned</p>
          <p className="mt-1 font-display text-xl font-semibold tabular-nums">
            {formatMtp(view.miner.squadEarned, 2)}
          </p>
        </div>
      </div>

      {view.squad.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl bg-surface px-4 py-10 text-center shadow-border">
          <Users className="size-6 text-subtle" />
          <p className="text-sm text-muted">
            No miners yet. Share your link — they qualify once they start mining.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {view.squad.map((row) => (
            <li
              key={row.id}
              className="flex items-center justify-between rounded-xl bg-surface px-3 py-3 shadow-border"
            >
              <div>
                <p className="text-sm font-medium">{row.name}</p>
                <p className="text-xs text-muted">
                  Lv {row.level} · {row.mining ? "Mining" : "Idle"}
                </p>
              </div>
              <span
                className={
                  row.qualified
                    ? "rounded bg-mint/15 px-1.5 py-0.5 text-[10px] font-medium text-mint"
                    : "rounded bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-subtle"
                }
              >
                {row.qualified ? "Qualified" : "Unqualified"}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div>
        <h2 className="font-display text-lg font-semibold">Referral history</h2>
        {view.referralHistory.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No referral rewards yet.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {view.referralHistory.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between rounded-xl bg-surface px-3 py-3 shadow-border"
              >
                <div>
                  <p className="text-sm font-medium">
                    {row.kind === "referral_bonus" ? "Referral bonus" : `Squad commission (${SQUAD_COMMISSION * 100}%)`}
                  </p>
                  <p className="text-[11px] text-muted">
                    {row.note ? `${row.note} · ` : ""}
                    {new Date(row.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <span className="text-sm tabular-nums text-mint">
                  +{formatMtp(row.amount, 2)} {TOKEN_SYMBOL}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
      }
