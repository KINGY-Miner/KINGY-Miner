import { TOKEN_SYMBOL } from "./config";
import { toFriendlyAddress } from "./ids";

/** Telegram HTML needs these three characters escaped. */
export const esc = (s: string | number | undefined | null): string =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const LINE = "━━━━━━━━━━━━━━━━━━";
const n = (v: number, max = 6) =>
  (Math.round(v * 10 ** max) / 10 ** max).toLocaleString("en-US", { maximumFractionDigits: max });
const when = (t: number) =>
  new Date(t).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

type W = {
  id: string;
  amount: number;
  fee?: number;
  net?: number;
  address: string;
  txHash?: string;
  createdAt: number;
};
const net = (w: W) => w.net ?? w.amount;

// --------------------------- Withdrawals ---------------------------------

export function withdrawPendingUser(w: W): string {
  return [
    "💸 <b>Withdrawal request received</b>",
    LINE,
    `🧾 <b>Request</b>  <code>${esc(w.id)}</code>`,
    `🪙 <b>Amount</b>  ${n(w.amount)} ${TOKEN_SYMBOL}`,
    `🏷 <b>Fee</b>  ${n(w.fee ?? 0)} ${TOKEN_SYMBOL}`,
    `✅ <b>You receive</b>  ${n(net(w))} ${TOKEN_SYMBOL}`,
    `📬 <b>To</b>  <code>${esc(toFriendlyAddress(w.address))}</code>`,
    `🕒 ${when(w.createdAt)}`,
    LINE,
    "⏳ <b>In review.</b> We will send your payout soon and message you here.",
  ].join("\n");
}

export function withdrawPendingAdmin(w: W, who: { name: string; id: string | number }, status: string): string {
  return [
    "🔔 <b>New withdrawal to pay</b>",
    LINE,
    `👤 ${esc(who.name)}  (<code>${esc(who.id)}</code>)`,
    `🧾 <code>${esc(w.id)}</code>`,
    `🪙 ${n(w.amount)} ${TOKEN_SYMBOL}  ·  fee ${n(w.fee ?? 0)}`,
    `💎 <b>SEND ${n(net(w))} ${TOKEN_SYMBOL}</b>`,
    `📬 <code>${esc(toFriendlyAddress(w.address))}</code>`,
    `🛡 ${esc(status)}`,
    LINE,
    "Send the payout, then press Approve.",
  ].join("\n");
}

export function withdrawDoneUser(w: W): string {
  return [
    "✅ <b>Your payout is on its way!</b>",
    LINE,
    `🧾 <code>${esc(w.id)}</code>`,
    `💎 <b>Sent</b>  ${n(net(w))} ${TOKEN_SYMBOL}`,
    `📬 <code>${esc(toFriendlyAddress(w.address))}</code>`,
    ...(w.txHash ? [`🔗 <b>TX</b>  <code>${esc(w.txHash)}</code>`] : []),
    LINE,
    `Thank you for using KINGY Miner 🙏`,
  ].join("\n");
}

export function withdrawRejectedUser(w: W): string {
  return [
    "❌ <b>Withdrawal declined</b>",
    LINE,
    `🧾 <code>${esc(w.id)}</code>`,
    `🪙 ${n(w.amount)} ${TOKEN_SYMBOL} are back in your balance.`,
    LINE,
    "Please check your wallet address and try again, or contact support.",
  ].join("\n");
}

// ----------------------------- Deposits ----------------------------------

export function depositDoneUser(d: { id: string; label: string; paid: number; coins: number }): string {
  return [
    "🎉 <b>Deposit received!</b>",
    LINE,
    `🧾 <code>${esc(d.id)}</code>`,
    `💎 <b>Paid</b>  ${n(d.paid)} ${esc(d.label)}`,
    `🪙 <b>Added</b>  +${n(d.coins)} ${TOKEN_SYMBOL}`,
    LINE,
    "Your balance is updated. Open KINGY Miner to level up ⚡",
  ].join("\n");
}

export function depositDoneAdmin(
  d: { id: string; label: string; paid: number; coins: number; tx?: string },
  who: { name: string; id: string | number },
): string {
  return [
    "💰 <b>New deposit</b>",
    LINE,
    `👤 ${esc(who.name)}  (<code>${esc(who.id)}</code>)`,
    `🧾 <code>${esc(d.id)}</code>`,
    `💎 ${n(d.paid)} ${esc(d.label)}`,
    `🪙 Credited ${n(d.coins)} ${TOKEN_SYMBOL}`,
    ...(d.tx ? [`🔗 <code>${esc(d.tx)}</code>`] : []),
  ].join("\n");
}

// ------------------------ Account verification ------------------------------

export const verifyDoneUser = (name: string) =>
  [
    "✅ <b>Account verified!</b>",
    LINE,
    `Hey ${esc(name)}, your verification payment was received.`,
    "Your account is now verified and you can request withdrawals. 🎉",
  ].join("\n");

export function verifyDoneAdmin(
  d: { id: string; paid: number; tx?: string },
  who: { name: string; id: string | number },
): string {
  return [
    "🛡️ <b>Account verified</b>",
    LINE,
    `👤 ${esc(who.name)}  (<code>${esc(who.id)}</code>)`,
    `🧾 <code>${esc(d.id)}</code>`,
    `💎 ${n(d.paid)} TON verification fee`,
    ...(d.tx ? [`🔗 <code>${esc(d.tx)}</code>`] : []),
  ].join("\n");
}

// ----------------------- Withdraw unlocked ---------------------------------

export const withdrawUnlockedUser = (name: string) =>
  [
    "🔓 <b>Withdrawals unlocked for you!</b>",
    LINE,
    `Hey ${esc(name)},`,
    "Good news: your account can now withdraw. 🎉",
    "Open the app, go to <b>Wallet</b> and request your payout to your TON wallet.",
    LINE,
    "Tap the button below to open the app 👇",
  ].join("\n");
