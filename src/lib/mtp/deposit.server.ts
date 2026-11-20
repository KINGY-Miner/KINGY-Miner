import { randomInt } from "node:crypto";
import {
  DEPOSIT_TON_RATE,
  DEPOSIT_TTL_MS,
  getLevel,
  LEVELS,
  MIN_DEPOSIT_TON,
  MIN_DEPOSIT_USDT,
  NFT_COLLECTION_VALUES,
  NFT_DEFAULT_VALUE,
  PINNED_NFT_COLLECTIONS,
  TOKEN_SYMBOL,
  USDT_JETTON_MASTER,
} from "./config";
import { findMatchingNftTransfer, findMatchingPayment, type TonApiEvent } from "./deposit-match";
import { toFriendlyAddress } from "./ids";
import {
  addDeposit,
  getDeposit,
  getMiner,
  getSettings,
  getVerifyFee,
  incMinerPool,
  listAdmins,
  listDeposits,
  listDepositsByStatus,
  patchDeposit,
  setMinerFields,
  transitionDeposit,
} from "./store.server";
import { depositDoneAdmin, depositDoneUser, verifyDoneAdmin, verifyDoneUser } from "./messages.server";
import { ownerChatId, sendTelegram } from "./telegram.server";
import {
  commentPayloadBase64,
  friendlyTonAddress,
  jettonTransferPayloadBase64,
  nftTransferPayloadBase64,
  normalizeTonAddress,
  parseTonAddress,
} from "./ton-boc";
import type {
  AppSettings,
  Deposit,
  DepositInfo,
  DepositStatus,
  DepositToken,
  NftItemView,
  PreparedDeposit,
} from "./types";

/** Payment memo prefix, e.g. KINGY-DAB12CD34. Deposits already waiting keep the memo they were given (matching uses the stored memo). */
const MEMO_PREFIX = "KINGY";

type CoinToken = "ton" | "usdt";
const DECIMALS: Record<DepositToken, number> = { ton: 9, usdt: 6, nft: 0 };
const LABEL: Record<DepositToken, string> = { ton: "TON", usdt: "USDT", nft: "NFT" };

/** "1 TON", "2 USDT" or `NFT "name"` for messages. */
function describe(dep: Deposit): string {
  if (dep.token === "nft") return `NFT "${dep.nftName || "NFT"}"`;
  return `${fmt(dep.amount)} ${LABEL[dep.token ?? "ton"]}`;
}
const JETTON_GAS_NANO = 50_000_000n; // 0.05 TON attached to a jetton transfer (excess is returned)
const TON_FEE_RESERVE_NANO = 20_000_000n; // 0.02 TON kept back for the network fee
// There used to be a cap on how many unpaid deposits a miner could have open at once ("You already
// have deposits waiting for payment"). It is gone: a miner can now start as many deposits/holds in a
// row as they want. Unpaid ones still self-clear after DEPOSIT_TTL_MS (30 minutes) so the list never
// grows forever, and the "Your deposits" list below the form still shows every one of them to check or
// refund — so nothing is hidden, there is just no longer a hard stop on starting a new one.

/** A problem the user can fix (not enough balance, closed, ...). Shown as-is in the app. */
class DepositUserError extends Error {}

export function fmt(n: number): string {
  return String(Math.round(n * 1e6) / 1e6);
}

// ---------------------------------------------------------------------------
// TonAPI
// ---------------------------------------------------------------------------

class TonApiError extends Error {
  status: number;
  constructor(status: number) {
    super(`TonAPI ${status}`);
    this.status = status;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Bounds how long a caller waits for a TonAPI-backed check before giving up on it. TonAPI's own pacing
 * above can make an individual call wait up to MAX_GAP_MS just for its turn, and that is fine for a
 * background refresh — but a balance check that runs right before the wallet opens must never hold the
 * wallet-open step hostage to that queue. Callers that use this treat a timeout exactly like any other
 * TonAPI failure (skip the check, or show a friendly error), they just don't wait as long to find out.
 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms)),
  ]);
}

// Many users poll TonAPI at once (deposits, NFT holds), and most of those requests are for
// different addresses, so a short cache alone cannot absorb the volume. Instead every call goes
// through one shared, self-adjusting pace: it speeds up while TonAPI is answering normally and
// backs off (up to one call every 8s) as soon as "429 Too Many Requests" starts coming back, so
// the app always asks for a bit less than the key currently allows instead of hammering it.
// TONAPI_RPS sets the fastest it is ever allowed to go; raise it if a paid key allows more.
const TONAPI_RPS = Number(process.env.TONAPI_RPS) > 0 ? Number(process.env.TONAPI_RPS) : 2;
const BASE_GAP_MS = Math.max(1, Math.floor(1000 / TONAPI_RPS));
const MAX_GAP_MS = 8_000;
let gapMs = BASE_GAP_MS;
let lastSentAt = 0;
let lastRateLimitedAt = 0;
let gate: Promise<void> = Promise.resolve();
function reserveSlot(): Promise<void> {
  const turn = gate.then(async () => {
    // If it has been quiet on the 429 front for a while, stop waiting for a string of individual
    // successes to earn the pace back one step at a time (noteOk alone needs ~15 of them to get from
    // MAX_GAP_MS back to normal) and just drop straight back to the normal pace. A key that was fine 15
    // seconds ago and has not been touched since has not gotten worse in the meantime.
    if (gapMs > BASE_GAP_MS && Date.now() - lastRateLimitedAt > 15_000) gapMs = BASE_GAP_MS;
    const wait = lastSentAt + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastSentAt = Date.now();
  });
  gate = turn.catch(() => undefined);
  return turn;
}
function noteOk(): void {
  gapMs = Math.max(BASE_GAP_MS, Math.floor(gapMs * 0.85));
}
function noteRateLimited(): void {
  lastRateLimitedAt = Date.now();
  gapMs = Math.min(MAX_GAP_MS, Math.max(gapMs * 2, BASE_GAP_MS * 2));
}

// The same address/path is often asked for again a moment later (a deposit poll every few seconds,
// several open deposits for one admin wallet); a short cache answers those without another call.
const CACHE_TTL_MS = 6_000;
const cache = new Map<string, { at: number; value: unknown }>();

// This was the main cause of the 429 storm: every open deposit polls every few seconds, and since they
// all pay the SAME admin wallet, every one of those polls asks TonAPI for that one wallet's event list
// — the exact same path. The cache above only helps once a call has actually succeeded; while TonAPI is
// struggling and calls are failing, nothing gets cached, so 10 people mid-deposit at once became 10
// separate requests for identical data, each taking its own turn in the queue. This map makes concurrent
// callers for the same path share one in-flight request instead: however many people ask for the same
// thing at the same moment, TonAPI only ever sees one call for it.
const inflight = new Map<string, Promise<unknown>>();

async function tonapi<T>(path: string): Promise<T> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as T;
  const running = inflight.get(path);
  if (running) return running as Promise<T>;

  const task = (async (): Promise<T> => {
    const base = (process.env.TONAPI_URL || "https://tonapi.io").replace(/\/$/, "");
    const headers: Record<string, string> = { accept: "application/json" };
    const key = process.env.TONAPI_KEY;
    if (key) headers.authorization = `Bearer ${key}`;
    await reserveSlot();
    // One try per call: retrying here would only add more requests on top of an already-busy key.
    // Callers already cope with a failure here (a deposit still goes through, a list shows "tap
    // Refresh"), and the next call naturally lands after the gap above has grown.
    const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      if (res.status === 429) noteRateLimited();
      throw new TonApiError(res.status);
    }
    noteOk();
    const value = (await res.json()) as T;
    cache.set(path, { at: Date.now(), value });
    if (cache.size > 1000) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    return value;
  })();

  inflight.set(path, task);
  try {
    return await task;
  } finally {
    inflight.delete(path);
  }
}

function acct(addr: { wc: number; hash: Uint8Array }): string {
  return friendlyTonAddress(addr, false);
}

async function tonBalance(addr: { wc: number; hash: Uint8Array }): Promise<bigint> {
  try {
    const info = await tonapi<{ balance?: number | string }>(`/v2/accounts/${acct(addr)}`);
    return BigInt(String(info.balance ?? 0));
  } catch (err) {
    if (err instanceof TonApiError && err.status === 404) return 0n; // never-used wallet
    throw err;
  }
}

async function usdtWallet(
  owner: { wc: number; hash: Uint8Array },
): Promise<{ balance: bigint; wallet: string } | null> {
  try {
    const info = await tonapi<{ balance?: string; wallet_address?: { address?: string } }>(
      `/v2/accounts/${acct(owner)}/jettons/${USDT_JETTON_MASTER}`,
    );
    const wallet = info.wallet_address?.address;
    if (!wallet) return null;
    return { balance: BigInt(String(info.balance ?? 0)), wallet };
  } catch (err) {
    if (err instanceof TonApiError && err.status === 404) return null; // owns no USDT
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Settings / notifications
// ---------------------------------------------------------------------------

export async function getDepositInfo(): Promise<DepositInfo> {
  const s = await getSettings();
  const address = s.depositAddress ? toFriendlyAddress(s.depositAddress) : "";
  const tonRate = s.tonRate ?? DEPOSIT_TON_RATE;
  const usdtRate = s.usdtRate ?? 0;
  return {
    enabled: Boolean(address) && (tonRate > 0 || usdtRate > 0),
    address,
    tonRate,
    usdtRate,
    minTon: s.minDepositTon ?? MIN_DEPOSIT_TON,
    minUsdt: s.minDepositUsdt ?? MIN_DEPOSIT_USDT,
    maxTon: s.maxDepositTon ?? 0,
    maxUsdt: s.maxDepositUsdt ?? 0,
  };
}

async function notifyAdmins(body: Record<string, unknown>): Promise<void> {
  const ids = new Set<number>();
  const owner = ownerChatId();
  if (owner) ids.add(owner);
  // The owner can turn off deposit messages for admins with /admindepositmsgoff.
  if ((await getSettings()).depositMsgToAdmins !== false) {
    for (const admin of await listAdmins()) ids.add(admin.telegramId);
  }
  await Promise.all(
    [...ids].map((chatId) => sendTelegram("sendMessage", { chat_id: chatId, ...body })),
  );
}

function newDepositId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "D";
  for (let i = 0; i < 8; i += 1) out += alphabet[randomInt(alphabet.length)];
  return out;
}

// ---------------------------------------------------------------------------
// Create a deposit (server builds the exact wallet request)
// ---------------------------------------------------------------------------

export async function prepareDeposit(
  minerId: string,
  token: CoinToken,
  amount: number,
  opts: { skipMinimum?: boolean } = {},
): Promise<PreparedDeposit> {
  const label = LABEL[token];
  const miner = await getMiner(minerId);
  if (!miner) throw new Error("Miner not found.");
  if (!miner.wallet) throw new Error("Connect a TON wallet first.");

  const settings = await getSettings();
  const admin = settings.depositAddress ? parseTonAddress(settings.depositAddress) : null;
  if (!admin) throw new Error("Deposits are not open yet.");
  const rate = token === "ton" ? (settings.tonRate ?? DEPOSIT_TON_RATE) : (settings.usdtRate ?? 0);
  if (!(rate > 0)) throw new Error(`${label} deposits are not open yet.`);

  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter an amount.");
  const min = token === "ton" ? (settings.minDepositTon ?? MIN_DEPOSIT_TON) : (settings.minDepositUsdt ?? MIN_DEPOSIT_USDT);
  if (!opts.skipMinimum && amount < min) {
    throw new Error(`Minimum deposit is ${fmt(min)} ${label}.`);
  }
  const max = token === "ton" ? (settings.maxDepositTon ?? 0) : (settings.maxDepositUsdt ?? 0);
  if (max > 0 && amount > max) {
    throw new Error(`Maximum deposit is ${fmt(max)} ${label}.`);
  }
  const units = BigInt(Math.round(amount * 10 ** DECIMALS[token]));
  const user = parseTonAddress(miner.wallet);
  if (!user) throw new Error("Your wallet address is not valid. Reconnect your wallet.");

  const now = Date.now();

  // Balance check happens BEFORE the wallet opens, so the user gets a clear message when it can — but
  // it is capped at BALANCE_CHECK_TIMEOUT_MS so a busy TonAPI never holds up the wallet opening. For
  // TON this is advisory anyway (the wallet rejects the transaction itself if funds are short); the
  // two TonAPI calls a USDT deposit needs run in parallel, not one after another, to stay inside the
  // same time budget.
  const BALANCE_CHECK_TIMEOUT_MS = 4_000;
  let jettonWallet: string | null = null;
  try {
    if (token === "ton") {
      const ton = await withTimeout(tonBalance(user), BALANCE_CHECK_TIMEOUT_MS);
      if (ton < units + TON_FEE_RESERVE_NANO) {
        throw new DepositUserError(
          `Not enough TON in your wallet. You need ${fmt(amount)} TON plus a small network fee, but your wallet has ${fmt(Number(ton) / 1e9)} TON.`,
        );
      }
    } else {
      const [ton, usdt] = await Promise.all([
        withTimeout(tonBalance(user), BALANCE_CHECK_TIMEOUT_MS),
        withTimeout(usdtWallet(user), BALANCE_CHECK_TIMEOUT_MS),
      ]);
      if (!usdt || usdt.balance < units) {
        throw new DepositUserError(
          `Not enough USDT in your wallet. You need ${fmt(amount)} USDT but your wallet has ${fmt(Number(usdt?.balance ?? 0n) / 1e6)} USDT.`,
        );
      }
      if (ton < JETTON_GAS_NANO + TON_FEE_RESERVE_NANO) {
        throw new DepositUserError(
          "Keep at least 0.07 TON in your wallet to pay the network fee for a USDT transfer.",
        );
      }
      jettonWallet = usdt.wallet;
    }
  } catch (err) {
    if (err instanceof DepositUserError) throw new Error(err.message);
    // TonAPI unreachable or too slow: plain TON can still go ahead (the wallet checks funds itself),
    // but a USDT transfer needs the sender's jetton wallet address.
    console.error("[mtp] deposit balance check failed:", err instanceof Error ? err.message : err);
    if (token === "usdt") {
      throw new Error("Could not reach the TON network right now. Please try again in a minute.");
    }
  }

  const id = newDepositId();
  const comment = `${MEMO_PREFIX}-${id}`;
  const row: Deposit = {
    id,
    minerId: miner.id,
    amount,
    txHash: "",
    wallet: miner.wallet,
    createdAt: now,
    token,
    status: "pending",
    comment,
    expiresAt: now + DEPOSIT_TTL_MS,
    rate,
  };
  await addDeposit(row);

  const messages: PreparedDeposit["messages"] =
    token === "ton"
      ? [
          {
            address: friendlyTonAddress(admin, false),
            amount: units.toString(),
            payload: commentPayloadBase64(comment),
          },
        ]
      : [
          {
            address: friendlyTonAddress(parseTonAddress(jettonWallet!)!, true),
            amount: JETTON_GAS_NANO.toString(),
            payload: jettonTransferPayloadBase64({
              jettonAmount: units,
              destination: admin,
              responseTo: user,
              forwardTon: 1n,
              comment,
            }),
          },
        ];
  return { id, validUntil: Math.floor(now / 1000) + 600, messages };
}

// ---------------------------------------------------------------------------
// Verify payment on-chain and credit the pool
// ---------------------------------------------------------------------------

async function findPayment(dep: Deposit): Promise<{ tokens: number; txHash: string } | null> {
  if (!dep.token || !dep.comment) return null;
  const settings = await getSettings();
  const adminAddr = settings.depositAddress ? parseTonAddress(settings.depositAddress) : null;
  const admin = adminAddr ? normalizeTonAddress(settings.depositAddress) : null;
  if (!adminAddr || !admin) return null;
  const data = await tonapi<{ events?: TonApiEvent[] }>(
    `/v2/accounts/${acct(adminAddr)}/events?limit=100`,
  );
  if (dep.token === "nft") {
    const nft = normalizeTonAddress(dep.nftAddress);
    if (!nft) return null;
    const hit = findMatchingNftTransfer(data.events ?? [], {
      nft,
      admin,
      sender: normalizeTonAddress(dep.wallet),
      sinceMs: dep.createdAt - 120_000,
    });
    return hit ? { tokens: 1, txHash: hit.txHash } : null;
  }
  const decimals = DECIMALS[dep.token];
  const match = findMatchingPayment(data.events ?? [], {
    token: dep.token,
    comment: dep.comment,
    admin,
    jettonMaster: normalizeTonAddress(USDT_JETTON_MASTER) ?? undefined,
    minUnits: BigInt(Math.round(dep.amount * 10 ** decimals)),
  });
  if (!match) return null;
  return { tokens: Number(match.units) / 10 ** decimals, txHash: match.txHash };
}

async function completeDeposit(
  dep: Deposit,
  paid: { tokens: number; txHash: string },
): Promise<boolean> {
  if (dep.purpose === "verify") return completeVerifyPayment(dep, paid);
  const rate = dep.rate ?? 0;
  const mtp =
    dep.token === "nft" ? (dep.mtp ?? 0) : Math.round(paid.tokens * rate * 1e6) / 1e6;
  // Atomic status change first: only ONE caller can win, so the pool is credited once.
  const done = await transitionDeposit(dep.id, ["pending", "expired"], {
    status: "completed",
    amount: paid.tokens,
    txHash: paid.txHash,
    paidAt: Date.now(),
    mtp,
  });
  if (!done) return false;
  await incMinerPool(dep.minerId, mtp);
  const miner = await getMiner(dep.minerId);
  if (dep.token === "nft") {
    if (miner?.telegramId) {
      await sendTelegram("sendMessage", {
        chat_id: miner.telegramId,
        text: [
          `NFT hold ${dep.id} — Completed ✅`,
          "",
          `Received: ${describe(dep)}`,
          `Added to your pool: ${fmt(mtp)} ${TOKEN_SYMBOL}`,
        ].join("\n"),
      });
    }
    await notifyAdmins({
      text: [
        "NFT hold completed",
        `ID: ${dep.id}`,
        `Miner: ${miner?.name ?? dep.minerId} (${miner?.telegramId ?? dep.minerId})`,
        `Received: ${describe(dep)}`,
        `Pool credit: ${fmt(mtp)} ${TOKEN_SYMBOL}`,
      ].join("\n"),
    });
    return true;
  }
  const label = LABEL[dep.token ?? "ton"];
  const info = { id: dep.id, label, paid: paid.tokens, coins: mtp };
  if (miner?.telegramId) {
    await sendTelegram("sendMessage", {
      chat_id: miner.telegramId,
      parse_mode: "HTML",
      text: depositDoneUser(info),
    });
  }
  await notifyAdmins({
    parse_mode: "HTML",
    text: depositDoneAdmin(
      { ...info, tx: paid.txHash || undefined },
      { name: miner?.name ?? dep.minerId, id: miner?.telegramId ?? dep.minerId },
    ),
  });
  return true;
}

export async function checkDeposit(
  minerId: string,
  id: string,
  sent = false,
): Promise<DepositStatus> {
  const dep = await getDeposit(id);
  if (!dep || dep.minerId !== minerId || !dep.token) throw new Error("Deposit not found.");
  const now = Date.now();

  if (sent && !dep.submittedAt && dep.status === "pending") {
    await patchDeposit(dep.id, { submittedAt: now });
    const miner = await getMiner(minerId);
    if (miner?.telegramId) {
      await sendTelegram("sendMessage", {
        chat_id: miner.telegramId,
        text: [
          `${dep.purpose === "verify" ? "Verification payment" : dep.token === "nft" ? "NFT hold" : "Deposit"} ${dep.id} — Pending ⏳`,
          "",
          `${dep.token === "nft" ? "Item" : "Amount"}: ${describe(dep)}`,
          "We are waiting for the network to confirm your payment. You will get a message when it is completed.",
        ].join("\n"),
      });
    }
  }

  // Late payments are still accepted for expired deposits.
  if (dep.status === "pending" || dep.status === "expired") {
    let paid: { tokens: number; txHash: string } | null = null;
    try {
      paid = await findPayment(dep);
    } catch (err) {
      console.error("[mtp] deposit check failed:", err instanceof Error ? err.message : err);
    }
    if (paid) await completeDeposit(dep, paid);
    else if (dep.status === "pending" && now > (dep.expiresAt ?? 0)) {
      await transitionDeposit(dep.id, ["pending"], { status: "expired" });
    }
  }
  return (await getDeposit(id))?.status ?? dep.status ?? "pending";
}

/** Owner tool: credit a deposit after checking the payment yourself (e.g. TonAPI was down). */
export async function confirmDepositManually(id: string, by: number): Promise<string> {
  const dep = await getDeposit(id);
  if (!dep || !dep.token) return "Deposit not found.";
  if (dep.status !== "pending" && dep.status !== "expired") return `Already ${dep.status}.`;
  const ok = await completeDeposit(dep, { tokens: dep.amount, txHash: `manual:${by}` });
  if (dep.purpose === "verify") {
    return ok ? `Verification payment ${dep.id} confirmed. The account is now verified.` : "Already handled.";
  }
  const credit = dep.token === "nft" ? (dep.mtp ?? 0) : dep.amount * (dep.rate ?? 0);
  return ok
    ? `Deposit ${dep.id} credited: ${describe(dep)} → ${fmt(credit)} ${TOKEN_SYMBOL}.`
    : "Already handled.";
}

// ---------------------------------------------------------------------------
// Account verification: a one-time VERIFY_FEE_TON payment to the deposit wallet.
// It uses the same memo + on-chain check as a deposit, but it is never credited to the
// pool; once the payment is found the account is marked verified (accountVerified).
// ---------------------------------------------------------------------------

export async function prepareVerifyPayment(minerId: string): Promise<PreparedDeposit> {
  const miner = await getMiner(minerId);
  if (!miner) throw new Error("Miner not found.");
  if (miner.accountVerified) throw new Error("Your account is already verified.");
  if (!miner.wallet) throw new Error("Connect a TON wallet first.");

  const settings = await getSettings();
  const admin = settings.depositAddress ? parseTonAddress(settings.depositAddress) : null;
  if (!admin) throw new Error("Account verification is not open yet.");
  const user = parseTonAddress(miner.wallet);
  if (!user) throw new Error("Your wallet address is not valid. Reconnect your wallet.");

  if (settings.verifyEnabled === false) throw new Error("Account verification is not required right now.");
  const verifyFee = await getVerifyFee();
  const units = BigInt(Math.round(verifyFee * 1e9));
  try {
    const ton = await tonBalance(user);
    if (ton < units + TON_FEE_RESERVE_NANO) {
      throw new DepositUserError(
        `Not enough TON in your wallet. You need ${fmt(verifyFee)} TON plus a small network fee, but your wallet has ${fmt(Number(ton) / 1e9)} TON.`,
      );
    }
  } catch (err) {
    if (err instanceof DepositUserError) throw new Error(err.message);
    // TonAPI unreachable: the wallet checks the funds itself, so let the payment go ahead.
    console.error("[mtp] verify balance check failed:", err instanceof Error ? err.message : err);
  }

  const now = Date.now();
  // Reuse a payment that is still open, so tapping Verify twice never creates two payments.
  const open = (await listDeposits(miner.id)).find(
    (d) => d.purpose === "verify" && d.status === "pending" && (d.expiresAt ?? 0) > now && d.comment,
  );
  let id: string;
  let comment: string;
  if (open) {
    id = open.id;
    comment = open.comment!;
  } else {
    id = newDepositId();
    comment = `${MEMO_PREFIX}-${id}`;
    await addDeposit({
      id,
      minerId: miner.id,
      amount: verifyFee,
      txHash: "",
      wallet: miner.wallet,
      createdAt: now,
      token: "ton",
      status: "pending",
      comment,
      expiresAt: now + DEPOSIT_TTL_MS,
      purpose: "verify",
    });
  }
  return {
    id,
    validUntil: Math.floor(now / 1000) + 600,
    messages: [
      {
        address: friendlyTonAddress(admin, false),
        amount: units.toString(),
        payload: commentPayloadBase64(comment),
      },
    ],
  };
}

async function completeVerifyPayment(
  dep: Deposit,
  paid: { tokens: number; txHash: string },
): Promise<boolean> {
  // Atomic status change first: only ONE caller can win, so the account is verified (and announced) once.
  const done = await transitionDeposit(dep.id, ["pending", "expired"], {
    status: "completed",
    amount: paid.tokens,
    txHash: paid.txHash,
    paidAt: Date.now(),
    mtp: 0,
  });
  if (!done) return false;
  await setMinerFields(dep.minerId, {
    accountVerified: true,
    verifiedAt: Date.now(),
    verifyTx: paid.txHash,
  });
  const miner = await getMiner(dep.minerId);
  if (miner?.telegramId) {
    await sendTelegram("sendMessage", {
      chat_id: miner.telegramId,
      parse_mode: "HTML",
      text: verifyDoneUser(miner.name),
    });
  }
  await notifyAdmins({
    parse_mode: "HTML",
    text: verifyDoneAdmin(
      { id: dep.id, paid: paid.tokens, tx: paid.txHash || undefined },
      { name: miner?.name ?? dep.minerId, id: miner?.telegramId ?? dep.minerId },
    ),
  });
  return true;
}

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

export async function requestRefund(minerId: string, id: string): Promise<void> {
  const dep = await getDeposit(id);
  if (!dep || dep.minerId !== minerId || !dep.token) throw new Error("Deposit not found.");
  if (dep.purpose === "verify") throw new Error("The verification fee cannot be refunded.");
  const miner = await getMiner(minerId);
  if (!miner) throw new Error("Miner not found.");
  const deduct = Math.min(dep.mtp ?? 0, Math.max(0, miner.pool));
  const changed = await transitionDeposit(dep.id, ["completed"], {
    status: "refund_requested",
    refundRequestedAt: Date.now(),
    deducted: deduct,
  });
  if (!changed) throw new Error("This deposit cannot be refunded right now.");
  if (deduct > 0) await incMinerPool(minerId, -deduct);

  if (miner.telegramId) {
    await sendTelegram("sendMessage", {
      chat_id: miner.telegramId,
      text: [
        `Refund ${dep.id} — Requested ⏳`,
        "",
        `${describe(dep)} will be sent back to your wallet after review.`,
        `${fmt(deduct)} ${TOKEN_SYMBOL} was removed from your pool.`,
      ].join("\n"),
    });
  }
  await notifyAdmins({
    text: [
      "Refund request",
      `ID: ${dep.id}`,
      `Miner: ${miner.name} (${miner.telegramId ?? miner.id})`,
      `SEND BACK: ${describe(dep)}`,
      ...(dep.token === "nft" && dep.nftAddress
        ? [`NFT address: ${friendlyTonAddress(parseTonAddress(dep.nftAddress)!, true)}`]
        : []),
      `To: ${toFriendlyAddress(dep.wallet ?? miner.wallet ?? "—")}`,
      `Pool removed: ${fmt(deduct)} ${TOKEN_SYMBOL}`,
    ].join("\n"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: "Refunded + TX hash", callback_data: `f:tx:${dep.id}` },
          { text: "Refunded", callback_data: `f:ok:${dep.id}` },
        ],
        [{ text: "Reject", callback_data: `f:no:${dep.id}` }],
      ],
    },
  });
}

export async function resolveRefund(
  id: string,
  action: "refunded" | "rejected",
  by: number,
  txHash?: string,
): Promise<string> {
  const dep = await getDeposit(id);
  if (!dep || !dep.token) return "Deposit not found.";
  if (dep.status !== "refund_requested") return `Not waiting for a refund (status: ${dep.status}).`;
  const miner = await getMiner(dep.minerId);
  const hash = txHash?.trim().slice(0, 128);

  if (action === "refunded") {
    const done = await transitionDeposit(dep.id, ["refund_requested"], {
      status: "refunded",
      refundedAt: Date.now(),
      resolvedBy: by,
      ...(hash ? { refundTx: hash } : {}),
    });
    if (!done) return "Already handled.";
    if (miner?.telegramId) {
      await sendTelegram("sendMessage", {
        chat_id: miner.telegramId,
        text: [
          `Refund ${dep.id} — Completed ✅`,
          "",
          `Sent back: ${describe(dep)}`,
          `Wallet: ${toFriendlyAddress(dep.wallet ?? miner.wallet ?? "—")}`,
          ...(hash ? [`TX: ${hash}`] : []),
        ].join("\n"),
      });
    }
    return `Refund ${dep.id} marked as sent${hash ? " with TX hash" : ""}.`;
  }

  const done = await transitionDeposit(dep.id, ["refund_requested"], {
    status: "completed",
    refundRejectedAt: Date.now(),
    resolvedBy: by,
  });
  if (!done) return "Already handled.";
  if ((dep.deducted ?? 0) > 0) await incMinerPool(dep.minerId, dep.deducted!);
  if (miner?.telegramId) {
    await sendTelegram("sendMessage", {
      chat_id: miner.telegramId,
      text: [
        `Refund ${dep.id} — Rejected ❌`,
        "",
        `${fmt(dep.deducted ?? 0)} ${TOKEN_SYMBOL} was returned to your pool.`,
        "Contact the admin from the Mini App if you have questions.",
      ].join("\n"),
    });
  }
  return `Refund ${dep.id} rejected; pool restored.`;
}

export async function listRefundRequests(): Promise<Deposit[]> {
  return listDepositsByStatus(["refund_requested"]);
}

// ---------------------------------------------------------------------------
// NFT hold: the user sends any NFT they choose to the admin wallet; its pool credit
// value is whatever the owner set with /setnftvalue.
// ---------------------------------------------------------------------------

type TonNft = {
  address?: string;
  index?: number;
  collection?: { address?: string; name?: string };
  metadata?: { name?: string; image?: string };
  previews?: { resolution?: string; url?: string }[];
  trust?: string;
};

type RawNft = Omit<NftItemView, "value" | "pinned">;

const nftCache = new Map<string, { at: number; items: RawNft[] }>();
const NFT_CACHE_MS = 60_000; // normal refreshes reuse the list for a minute
const NFT_MIN_REFETCH_MS = 5_000; // even a forced refresh waits at least 5s (API rate limit)

function nftImage(item: TonNft): string | undefined {
  const previews = item.previews ?? [];
  const pick =
    previews.find((p) => p.resolution === "500x500") ?? previews[previews.length - 1] ?? previews[0];
  let url = pick?.url ?? item.metadata?.image;
  if (!url) return undefined;
  if (url.startsWith("ipfs://")) url = `https://ipfs.io/ipfs/${url.slice(7)}`;
  return /^https?:\/\//.test(url) ? url : undefined;
}

// TonAPI returns at most one page per call. A wallet with only a handful of NFTs (the common case)
// still costs just one call, since the loop below stops as soon as a page comes back short. The page
// cap below only guards against an absurd edge case (a wallet "holding" tens of thousands of spam
// NFTs) so one such wallet can't loop forever or monopolize the shared TonAPI rate budget — it does
// not limit a normal collector. 1 NFT shows 1, 100,000 NFTs show up to NFT_FETCH_PAGE_SIZE *
// NFT_FETCH_MAX_PAGES of them.
const NFT_FETCH_PAGE_SIZE = 1000;
const NFT_FETCH_MAX_PAGES = 100; // up to 100,000 NFTs

async function fetchOwnerNfts(
  ownerRaw: string,
  owner: { wc: number; hash: Uint8Array },
  force: boolean,
): Promise<RawNft[]> {
  const cached = nftCache.get(ownerRaw);
  const age = cached ? Date.now() - cached.at : Infinity;
  if (cached && (age < NFT_MIN_REFETCH_MS || (!force && age < NFT_CACHE_MS))) return cached.items;

  try {
    const items: RawNft[] = [];
    for (let page = 0; page < NFT_FETCH_MAX_PAGES; page += 1) {
      const offset = page * NFT_FETCH_PAGE_SIZE;
      const data = await tonapi<{ nft_items?: TonNft[] }>(
        `/v2/accounts/${acct(owner)}/nfts?limit=${NFT_FETCH_PAGE_SIZE}&offset=${offset}&indirect_ownership=false`,
      );
      const page_items = data.nft_items ?? [];
      for (const item of page_items) {
        const address = normalizeTonAddress(item.address);
        if (!address || item.trust === "blacklist") continue; // hide flagged spam / scam NFTs
        const name =
          item.metadata?.name?.trim() ||
          (item.collection?.name ? `${item.collection.name} #${item.index ?? ""}`.trim() : "NFT");
        items.push({
          address,
          name: name.slice(0, 60),
          image: nftImage(item),
          collection: normalizeTonAddress(item.collection?.address) ?? undefined,
        });
      }
      if (page_items.length < NFT_FETCH_PAGE_SIZE) break; // that was the last page
    }
    nftCache.set(ownerRaw, { at: Date.now(), items });
    return items;
  } catch (err) {
    // TonAPI down or too busy right now: a stale list (even past its normal minute) is still far more
    // useful than failing outright — it lets a hold go ahead on an NFT the person can clearly see in
    // the app. The wallet itself will refuse the transfer if that NFT is no longer actually theirs, so
    // nothing unsafe comes from trusting a slightly old list here. Only a wallet with no cached list at
    // all (its very first load) has no choice but to surface the error.
    if (cached) return cached.items;
    throw err;
  }
}

/**
 * What is this address on TON? A single NFT (we return its collection), something else (a
 * collection), or unknown when TonAPI could not answer right now.
 */
export async function lookupNft(
  raw: string,
): Promise<{ kind: "nft"; collection?: string } | { kind: "other" } | { kind: "unknown" }> {
  try {
    const item = await tonapi<TonNft>(`/v2/nfts/${encodeURIComponent(raw)}`);
    const col = item.collection?.address ? normalizeTonAddress(item.collection.address) : null;
    return { kind: "nft", collection: col ?? undefined };
  } catch (err) {
    if (err instanceof TonApiError && (err.status === 404 || err.status === 400)) return { kind: "other" };
    return { kind: "unknown" };
  }
}

let builtInCollections: Map<string, number> | null = null;
/** The collections that have a built-in value in config.ts, keyed by their raw address. */
export function builtInCollectionValues(): Map<string, number> {
  if (!builtInCollections) {
    builtInCollections = new Map();
    for (const [addr, value] of Object.entries(NFT_COLLECTION_VALUES)) {
      const raw = normalizeTonAddress(addr);
      if (raw) builtInCollections.set(raw, value);
    }
  }
  return builtInCollections;
}

let pinnedCollections: Set<string> | null = null;
/** The collections from config.ts whose NFTs are always pinned to the top, keyed by raw address. */
function pinnedCollectionSet(): Set<string> {
  if (!pinnedCollections) {
    pinnedCollections = new Set();
    for (const addr of PINNED_NFT_COLLECTIONS) {
      const raw = normalizeTonAddress(addr);
      if (raw) pinnedCollections.add(raw);
    }
  }
  return pinnedCollections;
}

/** The default value of any NFT: the owner's /setnftvalue default, else NFT_DEFAULT_VALUE in config.ts (0 = off). */
export function nftDefaultFor(settings: AppSettings): number {
  const set = settings.nftDefaultValue;
  return typeof set === "number" && set >= 0 ? set : NFT_DEFAULT_VALUE;
}

/**
 * Pool credit for an NFT. Order: the value the owner set for this NFT, the value the owner set for
 * its collection, the built-in collection value, then the default for every other NFT.
 */
export function nftValueFor(settings: AppSettings, nft: string, collection?: string): number {
  const map = settings.nftValues ?? {};
  const own = map[nft];
  if (typeof own === "number" && own > 0) return own;
  if (collection) {
    const col = map[collection];
    if (typeof col === "number" && col > 0) return col;
    const builtIn = builtInCollectionValues().get(collection);
    if (builtIn && builtIn > 0) return builtIn;
  }
  return nftDefaultFor(settings);
}

export async function listNfts(minerId: string, force = false): Promise<NftItemView[]> {
  const miner = await getMiner(minerId);
  if (!miner) throw new Error("Miner not found.");
  if (!miner.wallet) throw new Error("Connect a TON wallet first.");
  const owner = parseTonAddress(miner.wallet);
  const ownerRaw = normalizeTonAddress(miner.wallet);
  if (!owner || !ownerRaw) throw new Error("Your wallet address is not valid. Reconnect your wallet.");
  let items: RawNft[];
  try {
    items = await fetchOwnerNfts(ownerRaw, owner, force);
  } catch (err) {
    console.error("[mtp] NFT list failed:", err instanceof Error ? err.message : err);
    throw new Error("Could not load your NFTs right now. Tap Refresh in a minute.");
  }
  const settings = await getSettings();
  const pinned = pinnedCollectionSet();
  return items.map((item) => ({
    ...item,
    value: nftValueFor(settings, item.address, item.collection),
    pinned: Boolean(item.collection && pinned.has(item.collection)),
  }));
}

export async function prepareNftHold(minerId: string, nftInput: string): Promise<PreparedDeposit> {
  const miner = await getMiner(minerId);
  if (!miner) throw new Error("Miner not found.");
  if (!miner.wallet) throw new Error("Connect a TON wallet first.");
  const settings = await getSettings();
  const admin = settings.depositAddress ? parseTonAddress(settings.depositAddress) : null;
  if (!admin) throw new Error("NFT holding is not open yet.");
  const user = parseTonAddress(miner.wallet);
  if (!user) throw new Error("Your wallet address is not valid. Reconnect your wallet.");
  const nftRaw = normalizeTonAddress(nftInput);
  const nft = nftRaw ? parseTonAddress(nftRaw) : null;
  if (!nftRaw || !nft) throw new Error("That NFT address is not valid.");

  // The NFT must really be in the user's wallet, and have a pool value.
  const owned = await listNfts(minerId, false);
  const item = owned.find((row) => row.address === nftRaw);
  if (!item) throw new Error("This NFT is not in your wallet. Tap Refresh and try again.");
  if (item.value <= 0) throw new Error("This NFT has no pool value yet.");

  const now = Date.now();
  const recent = await listDeposits(miner.id);
  const open = recent.filter((d) => d.status === "pending" && (d.expiresAt ?? 0) > now && d.purpose !== "verify");
  if (open.some((d) => d.token === "nft" && d.nftAddress === nftRaw)) {
    throw new Error("This NFT already has a hold waiting for payment. Check it in your deposits.");
  }

  try {
    const ton = await withTimeout(tonBalance(user), 4_000);
    if (ton < JETTON_GAS_NANO + TON_FEE_RESERVE_NANO) {
      throw new DepositUserError(
        "Keep at least 0.07 TON in your wallet to pay the network fee for sending an NFT.",
      );
    }
  } catch (err) {
    if (err instanceof DepositUserError) throw new Error(err.message);
    console.error("[mtp] NFT balance check failed:", err instanceof Error ? err.message : err);
  }

  const id = newDepositId();
  const comment = `${MEMO_PREFIX}-${id}`;
  const row: Deposit = {
    id,
    minerId: miner.id,
    amount: 1,
    txHash: "",
    wallet: miner.wallet,
    createdAt: now,
    token: "nft",
    status: "pending",
    comment,
    expiresAt: now + DEPOSIT_TTL_MS,
    mtp: item.value, // pool credit locked in now
    nftAddress: nftRaw,
    nftName: item.name,
    nftImage: item.image,
  };
  await addDeposit(row);
  return {
    id,
    validUntil: Math.floor(now / 1000) + 600,
    messages: [
      {
        address: friendlyTonAddress(nft, true),
        amount: JETTON_GAS_NANO.toString(),
        payload: nftTransferPayloadBase64({
          newOwner: admin,
          responseTo: user,
          forwardTon: 1n,
          comment,
        }),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// "Buy" — top up the pool by exactly what's needed to reach a specific level.
// This is a normal deposit under the hood (same on-chain check, same pool credit);
// only the amount and token are picked automatically instead of typed in by hand.
// ---------------------------------------------------------------------------

export async function prepareLevelUnlock(minerId: string, targetLevel: number): Promise<PreparedDeposit> {
  const row = getLevel(targetLevel);
  if (!row || targetLevel < 1 || targetLevel > LEVELS.length - 1) {
    throw new Error("Unknown level.");
  }
  const miner = await getMiner(minerId);
  if (!miner) throw new Error("Miner not found.");
  const neededMtp = Math.round((row.hold - miner.pool) * 1e6) / 1e6;
  if (neededMtp <= 0) throw new Error("You already have enough to reach this level.");

  const settings = await getSettings();
  const usdtRate = settings.usdtRate ?? 0;
  const tonRate = settings.tonRate ?? DEPOSIT_TON_RATE;

  // Prefer USDT when it's open; ANY problem with it — not enough balance, or TonAPI being slow or
  // unreachable — falls back to trying TON instead of failing the whole purchase outright. TON only
  // needs the wallet's own balance check (see prepareDeposit above), so it can still go ahead even in
  // a moment where TonAPI cannot be reached at all; only when TON also fails do we give up.
  let usdtFailed = false;
  if (usdtRate > 0) {
    try {
      return await prepareDeposit(minerId, "usdt", neededMtp / usdtRate, { skipMinimum: true });
    } catch {
      usdtFailed = true;
    }
  }
  if (!(tonRate > 0)) throw new Error("Deposits are not open yet.");
  try {
    return await prepareDeposit(minerId, "ton", neededMtp / tonRate, { skipMinimum: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (message.startsWith("Not enough TON")) {
      throw new Error(
        usdtFailed
          ? "Not enough USDT or TON in your wallet to unlock this level."
          : "Not enough TON in your wallet to unlock this level.",
      );
    }
    throw err;
  }
}
