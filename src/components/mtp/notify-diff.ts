import { DAILY_BONUS, MTP_PER_TH_PER_DAY, TOKEN_SYMBOL } from "@/lib/mtp/config";
import type { MinerView } from "@/lib/mtp/types";

export type SoundKind =
  | "claim"
  | "task"
  | "daily"
  | "referral"
  | "deposit"
  | "withdraw"
  | "payout"
  | "reject"
  | "level";

export type LevelUpDetail = {
  level: number;
  ths: number;
  thsGain: number;
  dailyGain: number;
};

export type Notice = {
  kind: SoundKind;
  tone: "success" | "error" | "info";
  text: string;
  levelUp?: LevelUpDetail;
};

const EPS = 1e-9;
// Small amounts must stay visible: 0.0003 is shown as 0.0003, not rounded to 0.
const fmt = (n: number) => (n >= 1 ? String(Math.round(n * 100) / 100) : String(Number(n.toFixed(6))));

/**
 * Compares two snapshots of the miner and describes what changed. Because it looks at the data
 * (not at which button was tapped), it also catches changes that happen outside the app, such as
 * an admin approving a withdrawal or a friend joining the squad.
 */
export function diffView(before: MinerView, after: MinerView): Notice[] {
  const out: Notice[] = [];
  const b = before.miner;
  const a = after.miner;

  // Rewards that add to claimedTotal: tasks, daily bonus and plain claims.
  let claimed = a.claimedTotal - b.claimedTotal;
  const beforeClaims = b.taskClaims ?? {};
  const afterClaims = a.taskClaims ?? {};
  for (const [id, claimedAt] of Object.entries(afterClaims)) {
    if (beforeClaims[id] === claimedAt) continue; // not a fresh claim (first load, or unrelated diff)
    const reward = after.tasks.find((task) => task.id === id)?.reward ?? 0;
    claimed -= reward;
    out.push({ kind: "task", tone: "success", text: `Task completed +${fmt(reward)} ${TOKEN_SYMBOL}` });
  }
  if (a.lastDailyAt && a.lastDailyAt !== b.lastDailyAt) {
    claimed -= DAILY_BONUS;
    out.push({ kind: "daily", tone: "success", text: `Daily bonus +${fmt(DAILY_BONUS)} ${TOKEN_SYMBOL}` });
  }
  if (claimed > EPS) {
    out.push({ kind: "claim", tone: "success", text: `Claimed +${fmt(claimed)} ${TOKEN_SYMBOL}` });
  }

  if (a.squadEarned - b.squadEarned > EPS) {
    out.push({
      kind: "referral",
      tone: "success",
      text: `Referral reward +${fmt(a.squadEarned - b.squadEarned)} ${TOKEN_SYMBOL}`,
    });
  }

  if (a.level > b.level) {
    const thsGain = after.ths - before.ths;
    out.push({
      kind: "level",
      tone: "success",
      text: `Level up! You are now level ${a.level}`,
      levelUp: {
        level: a.level,
        ths: after.ths,
        thsGain,
        dailyGain: thsGain * MTP_PER_TH_PER_DAY,
      },
    });
  }

  const oldWithdrawals = new Map(before.withdrawals.map((row) => [row.id, row]));
  for (const row of after.withdrawals) {
    const old = oldWithdrawals.get(row.id);
    const net = fmt(row.net ?? row.amount);
    if (!old) {
      out.push({ kind: "withdraw", tone: "info", text: `Withdrawal requested: ${net} ${TOKEN_SYMBOL}` });
    } else if (old.status === "pending" && row.status === "approved") {
      out.push({ kind: "payout", tone: "success", text: `Withdrawal completed ✅ ${net} ${TOKEN_SYMBOL} sent` });
    } else if (old.status === "pending" && row.status === "rejected") {
      out.push({
        kind: "reject",
        tone: "error",
        text: `Withdrawal rejected. ${fmt(row.amount)} ${TOKEN_SYMBOL} returned to your pool`,
      });
    }
  }

  const oldDeposits = new Map(before.deposits.map((row) => [row.id, row]));
  for (const row of after.deposits) {
    if (!row.token) continue;
    const old = oldDeposits.get(row.id);
    const gain = row.mtp ? ` +${fmt(row.mtp)} ${TOKEN_SYMBOL} in your pool` : "";
    const done = row.token === "nft" ? `NFT held${gain}` : `Deposit confirmed${gain}`;
    if (!old) {
      if (row.status === "completed") out.push({ kind: "deposit", tone: "success", text: done });
      continue;
    }
    if ((old.status === "pending" || old.status === "expired") && row.status === "completed") {
      out.push({ kind: "deposit", tone: "success", text: done });
    } else if (old.status === "completed" && row.status === "refund_requested") {
      out.push({ kind: "withdraw", tone: "info", text: "Refund requested. The pool credit was removed" });
    } else if (old.status === "refund_requested" && row.status === "refunded") {
      out.push({ kind: "payout", tone: "success", text: "Refund sent ✅" });
    } else if (old.status === "refund_requested" && row.status === "completed") {
      out.push({ kind: "reject", tone: "error", text: "Refund rejected. Your pool was restored" });
    }
  }
  return out;
}
