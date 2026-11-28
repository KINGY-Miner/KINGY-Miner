import { DEFAULT_TASK_COOLDOWN_MS, DEFAULT_WITHDRAW_NOTICE, REACT_CLAIM_MS, TOKEN_SYMBOL } from "./config";
import { adsRewardUrl } from "./ads-key.server";
import {
  adsConfig,
  claimReferralBonus,
  fmtAmount,
  getReferralBonus,
  getWithdrawRules,
  loadOrCreateMiner,
  refreshLatestPost,
  rejectWithdrawalQuiet,
  resolveWithdrawal,
  sendWelcome,
  joinListRaw,
} from "./engine.server";
import {
  builtInCollectionValues,
  confirmDepositManually,
  getDepositInfo,
  listRefundRequests,
  lookupNft,
  nftDefaultFor,
  resolveRefund,
} from "./deposit.server";
import { shortId, toFriendlyAddress } from "./ids";
import { getTokenPrice } from "./price.server";
import { withdrawRejectedUser, withdrawUnlockedUser } from "./messages.server";
import { friendlyTonAddress, normalizeTonAddress, parseTonAddress } from "./ton-boc";
import {
  addAdmin,
  addHistory,
  countByStatus,
  countMining,
  countVerifiedMiners,
  countTasks,
  deleteTask,
  getAdmin,
  getMinerByTelegram,
  getSettings,
  getVerifyFee,
  incMinerPool,
  setMinerFields,
  getTask,
  listAdmins,
  listPendingWithdrawals,
  listTasks,
  listPendingWithdrawalsBatch,
  listTelegramIds,
  removeAdmin,
  saveSettings,
  saveTask,
  unverifyBatch,
  unverifyMiner,
  userCounts,
} from "./store.server";
import {
  checkBotIsAdmin,
  clearButtons,
  matchesChannel,
  ownerChatId,
  parseChannelLink,
  postUrlFromChannel,
  sendTelegram,
  telegramCall,
  type TelegramResult,
} from "./telegram.server";
import type { TaskCategory, TaskDef, TaskVerification } from "./types";

type Dest = "users" | "channel" | "both";

type Flow =
  | {
      kind: "announce";
      step: "text" | "button" | "btntext" | "btnurl" | "dest" | "confirm";
      text?: string;
      image?: string;
      btnText?: string;
      btnUrl?: string;
      dest?: Dest;
    }
  | {
      kind: "announce_image";
      step: "photo" | "caption" | "button" | "btntext" | "btnurl" | "dest" | "confirm";
      text?: string;
      image?: string;
      btnText?: string;
      btnUrl?: string;
      dest?: Dest;
    }
  | {
      kind: "addtask";
      step: "category" | "title" | "reward" | "link" | "verify" | "channel" | "confirm";
      category?: TaskCategory;
      title?: string;
      detail?: string;
      reward?: number;
      link?: string;
      verification?: TaskVerification;
      channelId?: string;
    }
  | {
      kind: "edittask";
      step: "field" | "value" | "confirm";
      taskId: string;
      field?: "title" | "reward" | "link" | "category" | "verification" | "detail";
      value?: string;
    }
  | {
      kind: "welcome";
      step: "text" | "image" | "button" | "confirm";
      text?: string;
      image?: string;
      button?: string;
    }
  | { kind: "withdraw_hash"; id: string; chatId: number; messageId: number }
  | { kind: "refund_hash"; id: string; chatId: number; messageId: number };

type TgUser = { id: number; first_name?: string; username?: string };
type TgChat = { id: number; username?: string };
type TgMessage = {
  message_id: number;
  text?: string;
  caption?: string;
  from?: TgUser;
  chat: TgChat;
  photo?: Array<{ file_id: string }>;
};
type TgCallback = {
  id: string;
  from: TgUser;
  data?: string;
  message?: { chat: TgChat; message_id: number };
};
type TgUpdate = {
  message?: TgMessage;
  callback_query?: TgCallback;
  channel_post?: { message_id: number; chat: TgChat; text?: string };
};

const g = globalThis as typeof globalThis & { __mtpFlows?: Map<number, Flow> };

function flows(): Map<number, Flow> {
  if (!g.__mtpFlows) g.__mtpFlows = new Map();
  return g.__mtpFlows;
}

function isOwner(id: number): boolean {
  const owner = ownerChatId();
  return owner !== null && id === owner;
}

async function isAdmin(id: number): Promise<boolean> {
  if (isOwner(id)) return true;
  return Boolean(await getAdmin(id));
}

async function reply(chatId: number, text: string, extra: Record<string, unknown> = {}) {
  // Telegram rejects messages over 4096 characters, so a long text goes out in parts.
  if (text.length <= 4000) {
    await telegramCall("sendMessage", { chat_id: chatId, text, ...extra });
    return;
  }
  const parts: string[] = [];
  let rest = text;
  while (rest.length > 4000) {
    let cut = rest.lastIndexOf("\n", 4000);
    if (cut < 1000) cut = 4000;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  parts.push(rest);
  for (let i = 0; i < parts.length; i += 1) {
    await telegramCall("sendMessage", { chat_id: chatId, text: parts[i], ...(i === parts.length - 1 ? extra : {}) });
  }
}

async function answer(id: string, text?: string) {
  await telegramCall("answerCallbackQuery", { callback_query_id: id, text, show_alert: Boolean(text && text.length > 40) });
}

const USER_HELP = [
  "KINGY Miner",
  "",
  "/start — open the miner and save your account",
  "",
  "Mine KINGY, complete tasks, invite friends, withdraw to TON.",
].join("\n");

const ADMIN_HELP = [
  "Admin commands",
  "",
  "/stats — users, mining, withdrawals, tasks",
  "/totalusers — total / today / 7 days",
  "/withdrawals — pending withdrawals",
  "/approvewithdraw <id> [txhash]",
  "/rejectwithdraw <id> — refunds pool",
  "/withdrawsettings — min / max / fee",
  "/refunds — deposit refund requests",
  "/approverefund <id> [txhash]",
  "/rejectrefund <id>",
  "/depositsettings — address / rates",
  "/nftvalues — NFT hold values",
  "/announcement — text broadcast / channel post",
  "/announcementimage — image broadcast / channel post",
  "/addtask — create a task",
  "/edittask <id>",
  "/settaskcooldown <id> <hours> (0 = one-time only)",
  "/deletetask <id>",
  "/tasks — list tasks",
  "/adminlist — every admin with Telegram id, @username and name",
  "/ads — ads status, numbers and the AdsGram Reward URL",
  "/hidecontact — hide the Contact Admin button + box in the app",
  "/showcontact — show them again",
  "/verifystatus — verification on/off, fee, how many are verified",
  "/kingyprice — current KINGY price in USD (live or set by the owner)",
  "/hidetasks — hide the Tasks section from the app for everyone",
  "/showtasks — show the Tasks section again",
  "/setwelcome — edit /start message",
  "/welcomelogo — /start picture back to the built-in KINGY logo",
  "/withdrawmsg — show the withdraw notice (or set it: /withdrawmsg <text>)",
  "/withdrawmsgon — show the notice, withdrawals paused",
  "/withdrawmsgoff — hide the notice, withdrawals open",
  "/withdrawallow <telegramId> — this account can withdraw even while the notice is ON",
  "/withdrawallowremove <telegramId> — block that account again",
  "/withdrawallowlist — accounts that are allowed",
  "(same: /enablewithdrawerror · /disablewithdrawerror · /withdrawerrormessage · /editwithdrawerrormessage <text>)",
  "/maintainpopupon [message] — show the maintenance page to everyone",
  "/maintainpopupoff — back to the normal app",
  "/channeljoinpopupshow <channel link> — add a channel users must join (use it again to add more)",
  "/channeljoinlist — list the required channels",
  "/channeljoinremove <number> — remove one channel",
  "/noneedchanneljoin — turn the join popup OFF",
  "/rejectallwithdrow — reject every pending withdrawal and refund (owner)",
  "/cancel — abort the current flow",
  "",
  "Owner only",
  "/addadmin <telegramId>",
  "/removeadmin <telegramId>",
  "/sendcoinuser <telegramId> <amount> — send coins to a user",
  "/verifyuser <telegramId> — mark an account verified without payment",
  "/unverifyuser <telegramId> [more ids…] — remove verified status from one or more users",
  "/unverifyall — make EVERY verified account unverified (asks for yes first)",
  "/admindepositmsgon — admins also get deposit messages",
  "/admindepositmsgoff — only you (owner) get deposit messages",
  "/setminwithdraw <amount>",
  "/setmaxwithdraw <amount> (0 = no limit; NFT Holders are exempt)",
  "/setwithdrawfee <amount>",
  "/setkingyprice <USD|auto> — fix the KINGY price, or auto = live market price",
  "/setreferral <amount> — KINGY a member earns per referral (example: /setreferral 25). /setreferral default = back to built-in",
  "/setverifyfee <TON> — set the account verification fee (example: /setverifyfee 0.5)",
  "/verifyon — users must verify before withdrawing",
  "/verifyoff — verification not needed, the Verification box is hidden",
  "/setdepositaddress <address>",
  "/setdepositrate <ton|usdt> <KINGY per 1>",
  "/setmindeposit <ton|usdt> <amount>",
  "/setmaxdeposit <ton|usdt> <amount> (0 = no limit)",
  "/setnftvalue <nft or collection address|default> <KINGY> (0 = remove). A new value replaces the old one, a collection value also clears older single-NFT values of that collection.",
  "/clearnftvalues yes — remove ALL NFT hold values and start fresh",
  "/confirmdeposit <id> — credit manually",
  "",
  "Ads (owner)",
  "/adson · /adsoff — all ads on / off",
  "/adsmode <adsgram|monetag|both> — which network runs (both = AdsGram first, Monetag only when AdsGram has no ad)",
  "/setadsblock <reward|wallet> <id> — AdsGram block id (example: /setadsblock reward 62421 · /setadsblock wallet int-62423)",
  "/setmonetag <zone id|off> — Monetag zone id (from Monetag → Telegram Mini Apps)",
  "/setadreward <amount> — KINGY per watched ad (example: /setadreward 20)",
  "/setadlimit <number> — ads a user can watch per day (example: /setadlimit 20)",
  "/setwalletad <minutes|off> — ad when the Wallet opens, at most once per X minutes (0 = every time)",
  "/setopenad <seconds|off> — one automatic ad X seconds after the Mini App opens (example: /setopenad 7)",
].join("\n");

function largestPhoto(message: TgMessage): string | undefined {
  const photos = message.photo;
  if (!photos?.length) return undefined;
  return photos[photos.length - 1]?.file_id;
}

function parseCommand(text: string): { cmd: string; arg: string } {
  const trimmed = text.trim();
  const [raw, ...rest] = trimmed.split(/\s+/);
  const cmd = (raw || "").split("@")[0]!.toLowerCase();
  return { cmd, arg: rest.join(" ").trim() };
}

export async function handleBotUpdate(update: TgUpdate, origin: string): Promise<void> {
  if (update.channel_post) {
    await onChannelPost(update.channel_post);
    return;
  }
  if (update.callback_query) {
    await onCallback(update.callback_query, origin);
    return;
  }
  const message = update.message;
  if (!message?.from) return;
  const text = message.text || "";
  if (text.startsWith("/start")) {
    const payload = text.split(/\s+/)[1];
    await loadOrCreateMiner({
      minerId: `tg_${message.from.id}`,
      telegramId: message.from.id,
      name: message.from.first_name || "Miner",
      username: message.from.username,
      startParam: payload,
    });
    const webAppUrl = process.env.WEBAPP_URL || origin;
    await sendWelcome(message.chat.id, webAppUrl);
    return;
  }

  const admin = await isAdmin(message.from.id);
  if (text.startsWith("/help") || text === "/commands") {
    await reply(message.chat.id, admin ? `${USER_HELP}\n\n${ADMIN_HELP}` : USER_HELP);
    return;
  }
  if (!admin) return;

  if (text.startsWith("/cancel")) {
    flows().delete(message.from.id);
    await reply(message.chat.id, "Cancelled.");
    return;
  }

  const existing = flows().get(message.from.id);
  if (existing && !text.startsWith("/")) {
    await continueFlow(message, existing, origin);
    return;
  }
  if (existing && text.startsWith("/") && !["/announcement", "/announcementimage", "/addtask", "/edittask", "/setwelcome"].includes(parseCommand(text).cmd)) {
    // other commands cancel the flow
    flows().delete(message.from.id);
  }

  await handleAdminCommand(message, origin);
}

async function onChannelPost(post: { message_id: number; chat: { id: number; username?: string } }) {
  if (!matchesChannel(post.chat)) return;
  const url = postUrlFromChannel(post.chat, post.message_id);
  await refreshLatestPost(url);
}

async function onCallback(cb: TgCallback, origin: string) {
  const data = cb.data || "";
  const uid = cb.from.id;
  if (data.startsWith("r:")) {
    const msg = await claimReferralBonus(uid, data.slice(2));
    await answer(cb.id, msg);
    return;
  }
  if (data.startsWith("w:ok:") || data.startsWith("w:no:") || data.startsWith("w:tx:")) {
    if (!(await isAdmin(uid))) {
      await answer(cb.id, "Not authorized.");
      return;
    }
    const id = data.slice(5);
    if (data.startsWith("w:tx:")) {
      flows().set(uid, {
        kind: "withdraw_hash",
        id,
        chatId: cb.message?.chat.id ?? uid,
        messageId: cb.message?.message_id ?? 0,
      });
      await answer(cb.id);
      await reply(
        cb.message?.chat.id ?? uid,
        `Send the TX hash for ${id}, or type skip to approve without one.\n/cancel to abort.`,
      );
      return;
    }
    const msg = await resolveWithdrawal(id, data.startsWith("w:ok:") ? "approved" : "rejected", uid);
    await answer(cb.id, msg);
    if (cb.message) await clearButtons(cb.message.chat.id, cb.message.message_id);
    return;
  }

  if (data.startsWith("f:ok:") || data.startsWith("f:no:") || data.startsWith("f:tx:")) {
    if (!(await isAdmin(uid))) {
      await answer(cb.id, "Not authorized.");
      return;
    }
    const id = data.slice(5);
    if (data.startsWith("f:tx:")) {
      flows().set(uid, {
        kind: "refund_hash",
        id,
        chatId: cb.message?.chat.id ?? uid,
        messageId: cb.message?.message_id ?? 0,
      });
      await answer(cb.id);
      await reply(
        cb.message?.chat.id ?? uid,
        `Send the TX hash of the refund for ${id}, or type skip to mark it as sent without one.\n/cancel to abort.`,
      );
      return;
    }
    const msg = await resolveRefund(id, data.startsWith("f:ok:") ? "refunded" : "rejected", uid);
    await answer(cb.id, msg);
    if (cb.message) await clearButtons(cb.message.chat.id, cb.message.message_id);
    return;
  }
  if (data.startsWith("a:")) {
    if (!(await isAdmin(uid))) {
      await answer(cb.id, "Not authorized.");
      return;
    }
    await answer(cb.id);
    await continueFlowCallback(cb, data.slice(2), origin);
  }
}

// ---------------------------------------------------------------------------
// Bulk actions (/rejectallwithdrow, /unverifyall, announcements) with ONE live status message.
// The database work runs many at a time. Messages to users are sent as fast as Telegram allows
// (about 30 per second for a bot), with automatic waiting + retry when Telegram says "slow down".
// ---------------------------------------------------------------------------
let bulkRunning = false;

const BULK_MSG_PER_SEC = 27; // Telegram's limit is about 30 messages per second for one bot

const bar = (done: number, total: number) => {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
  const filled = Math.round(pct / 10);
  return `${"█".repeat(filled)}${"░".repeat(10 - filled)} ${pct}%`;
};

const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));
const clock = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

/** Spaces out sends so they never go over Telegram's rate limit. */
function makeLimiter(perSec: number) {
  let next = 0;
  return {
    async wait() {
      const now = Date.now();
      const at = Math.max(now, next);
      next = at + 1000 / perSec;
      if (at > now) await sleep(at - now);
    },
    pause(ms: number) {
      next = Math.max(next, Date.now() + ms);
    },
  };
}

type Limiter = ReturnType<typeof makeLimiter>;

/** One Telegram send with rate limiting and retry on 429. True = delivered. */
async function sendPaced(limiter: Limiter, method: string, body: Record<string, unknown>): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await limiter.wait();
    const res: TelegramResult = await telegramCall(method, body);
    if (res.ok) return true;
    const retry = res.parameters?.retry_after;
    if (retry) {
      limiter.pause((retry + 0.3) * 1000);
      continue;
    }
    return false; // user blocked the bot, chat not found, ...
  }
  return false;
}

/** One message that is edited in place (at most every 1.5 s) to show live progress. */
async function startLive(chatId: number, first: string) {
  const sent = await telegramCall("sendMessage", { chat_id: chatId, text: first });
  const messageId = (sent.result as { message_id?: number } | undefined)?.message_id;
  let last = 0;
  let lastText = first;
  let busy = false;
  return {
    async update(text: string, force = false) {
      if (!messageId || text === lastText) return;
      if (!force && (busy || Date.now() - last < 1500)) return;
      busy = true;
      last = Date.now();
      lastText = text;
      try {
        await telegramCall("editMessageText", { chat_id: chatId, message_id: messageId, text });
      } finally {
        busy = false;
      }
    },
  };
}

/** Runs worker() over items with N at a time. */
async function pool<T>(items: T[], size: number, worker: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i];
        i += 1;
        await worker(item as T);
      }
    }),
  );
}

/** Calls tick() every 1.5 s until stop() is called. */
function every(ms: number, tick: () => void) {
  const id = setInterval(tick, ms);
  return () => clearInterval(id);
}

async function runRejectAll(chatId: number, total: number, by: number): Promise<void> {
  const startedAt = Date.now();
  let rejected = 0;
  let skipped = 0;
  let failed = 0;
  let notified = 0;
  let notifyFailed = 0;
  let queued = 0;
  let producing = true;
  const queue: { chat: number; text: string }[] = [];
  const limiter = makeLimiter(BULK_MSG_PER_SEC);
  const live = await startLive(chatId, `⏳ Rejecting withdrawals…\n${bar(0, total)}\n0 / ${total}`);

  const render = (final: boolean, left = 0) => {
    const handled = rejected + skipped + failed;
    const elapsed = secs(Date.now() - startedAt);
    return [
      final ? "✅ Finished: rejecting withdrawals" : "⏳ Rejecting withdrawals…",
      bar(handled, total),
      `Rejected + refunded: ${rejected} / ${total}`,
      skipped ? `Already handled by someone else: ${skipped}` : "",
      failed ? `Failed (still pending): ${failed}` : "",
      `Users told: ${notified} / ${queued}${notifyFailed ? ` (could not reach ${notifyFailed})` : ""}`,
      final ? `Still pending now: ${left}` : `Left to reject: ${Math.max(0, total - handled)}`,
      `Time: ${clock(elapsed)}`,
    ]
      .filter(Boolean)
      .join("\n");
  };
  const stopTicker = every(1500, () => void live.update(render(false)));

  // Notifier: sends the "withdrawal declined" messages while the rejecting is still running.
  let qi = 0;
  const notifier = pool(Array.from({ length: 12 }), 12, async () => {
    for (;;) {
      if (qi < queue.length) {
        const item = queue[qi];
        qi += 1;
        const ok = await sendPaced(limiter, "sendMessage", { chat_id: item!.chat, parse_mode: "HTML", text: item!.text });
        if (ok) notified += 1;
        else notifyFailed += 1;
      } else if (producing) {
        await sleep(80);
      } else {
        return;
      }
    }
  });

  const failedIds = new Set<string>();
  try {
    for (let round = 0; round < 200; round += 1) {
      const rows = (await listPendingWithdrawalsBatch(1000)).filter((row) => !failedIds.has(row.id));
      if (rows.length === 0) break;
      await pool(rows, 40, async (row) => {
        try {
          const res = await rejectWithdrawalQuiet(row.id, by);
          if (!res.done) {
            skipped += 1;
            return;
          }
          rejected += 1;
          if (res.telegramId && res.row) {
            queue.push({ chat: res.telegramId, text: withdrawRejectedUser(res.row) });
            queued += 1;
          }
        } catch (err) {
          failed += 1;
          failedIds.add(row.id);
          console.error("[mtp] reject failed for", row.id, err instanceof Error ? err.message : err);
        }
      });
    }
  } finally {
    producing = false;
  }
  await notifier;
  stopTicker();
  await live.update(render(true, await countByStatus("pending")), true);
}

async function runUnverifyAll(chatId: number, total: number): Promise<void> {
  const startedAt = Date.now();
  let done = 0;
  const live = await startLive(chatId, `⏳ Unverifying accounts…\n${bar(0, total)}\n0 / ${total}`);
  const render = (final: boolean) =>
    [
      final ? "✅ Finished: unverify all" : "⏳ Unverifying accounts…",
      bar(done, total),
      `Unverified: ${done} / ${total}`,
      `Time: ${clock(secs(Date.now() - startedAt))}`,
    ].join("\n");
  const stopTicker = every(1500, () => void live.update(render(false)));
  try {
    for (let round = 0; round < 500; round += 1) {
      const n = await unverifyBatch(2000);
      if (n === 0) break;
      done += n;
    }
  } finally {
    stopTicker();
  }
  await live.update(render(true), true);
}

async function handleAdminCommand(message: TgMessage, origin: string) {
  const from = message.from!;
  const chatId = message.chat.id;
  const parsed = parseCommand(message.text || "");
  const arg = parsed.arg;
  // Friendly names for the withdraw notice commands (the short names keep working too).
  const COMMAND_ALIASES: Record<string, string> = {
    "/enablewithdrawerror": "/withdrawmsgon",
    "/ebablewithdrow": "/withdrawmsgon",
    "/disablewithdrawerror": "/withdrawmsgoff",
    "/disablewithdrawerrormessage": "/withdrawmsgoff",
    "/disabblewithdrowerrormassage": "/withdrawmsgoff",
    "/withdrawerrormessage": "/withdrawmsg",
    "/withdrowerrormassage": "/withdrawmsg",
    "/editwithdrawerrormessage": "/withdrawmsg",
    "/editewithdrowerrormassage": "/withdrawmsg",
  };
  const cmd = COMMAND_ALIASES[parsed.cmd] ?? parsed.cmd;

  if (cmd === "/stats") {
    const [users, mining, pendingW, tasks] = await Promise.all([
      userCounts(),
      countMining(),
      countByStatus("pending"),
      countTasks(),
    ]);
    await reply(
      chatId,
      [
        "KINGY Miner stats",
        `Users: ${users.total}  (today ${users.today}, 7d ${users.week})`,
        `Mining now: ${mining}`,
        `Tasks: ${tasks}`,
        `Pending withdrawals: ${pendingW}`,
      ].join("\n"),
    );
    return;
  }

  if (cmd === "/withdrawmsg" || cmd === "/withdrawmsgon" || cmd === "/withdrawmsgoff") {
    const cur = await getSettings();
    if (cmd === "/withdrawmsgon" || cmd === "/withdrawmsgoff") {
      const on = cmd === "/withdrawmsgon";
      await saveSettings({ withdrawBlockEnabled: on });
      await reply(
        chatId,
        on
          ? `✅ Withdraw notice is ON. Users see it and cannot withdraw.\n\nMessage:\n${cur.withdrawBlockText || DEFAULT_WITHDRAW_NOTICE}`
          : "✅ Withdraw notice is OFF. Users can withdraw normally.",
      );
      return;
    }
    if (arg.trim()) {
      const text = arg.trim().slice(0, 300);
      await saveSettings({ withdrawBlockText: text });
      await reply(
        chatId,
        `✅ Message saved:\n${text}\n\nStatus: ${cur.withdrawBlockEnabled ? "ON (users see it)" : "OFF (use /withdrawmsgon to show it)"}`,
      );
      return;
    }
    await reply(
      chatId,
      [
        `Withdraw notice: ${cur.withdrawBlockEnabled ? "ON (withdrawals paused)" : "OFF (withdrawals open)"}`,
        `Allowed accounts: ${cur.withdrawAllowIds?.length ?? 0} (see /withdrawallowlist)`,
        "",
        `Message:\n${cur.withdrawBlockText || DEFAULT_WITHDRAW_NOTICE}`,
        "",
        "Change it: /withdrawmsg <new text>",
        "Show to users: /withdrawmsgon",
        "Hide: /withdrawmsgoff",
      ].join("\n"),
    );
    return;
  }

  if (cmd === "/withdrawallow" || cmd === "/withdrawallowremove" || cmd === "/withdrawallowlist") {
    const cur = await getSettings();
    const ids = cur.withdrawAllowIds ?? [];
    const describeId = async (id: number) => {
      const m = await getMinerByTelegram(id);
      return `${id}${m ? ` (${m.name})` : ""}`;
    };
    if (cmd === "/withdrawallowlist") {
      await reply(
        chatId,
        [
          `Withdraw notice: ${cur.withdrawBlockEnabled ? "ON" : "OFF"}`,
          ids.length
            ? `Allowed accounts (${ids.length}), they can withdraw even while it is ON:\n${(await Promise.all(ids.map(describeId))).join("\n")}`
            : "No allowed accounts. While the notice is ON, nobody can withdraw.",
          "",
          "Add: /withdrawallow <telegramId>",
          "Remove: /withdrawallowremove <telegramId>",
        ].join("\n"),
      );
      return;
    }
    const id = Number(arg.trim());
    if (!Number.isInteger(id) || id <= 0) {
      await reply(chatId, `Usage: ${cmd} <telegramId>\nExample: ${cmd} 7657544184`);
      return;
    }
    if (cmd === "/withdrawallow") {
      if (ids.includes(id)) {
        await reply(chatId, `${await describeId(id)} is already allowed.`);
        return;
      }
      if (ids.length >= 200) {
        await reply(chatId, "You can allow up to 200 accounts. Remove some with /withdrawallowremove.");
        return;
      }
      await saveSettings({ withdrawAllowIds: [...ids, id] });
      // Tell the user in their own chat that withdrawals are now open for them.
      const target = await getMinerByTelegram(id);
      const appUrl = (process.env.WEBAPP_URL || "").replace(/\/$/, "");
      const sent = await telegramCall("sendMessage", {
        chat_id: id,
        parse_mode: "HTML",
        text: withdrawUnlockedUser(target?.name ?? "there"),
        ...(appUrl
          ? { reply_markup: { inline_keyboard: [[{ text: "💸 Open Withdraw", web_app: { url: `${appUrl}?tab=wallet` } }]] } }
          : {}),
      });
      await reply(
        chatId,
        `✅ ${await describeId(id)} can now withdraw. Everyone else still sees the notice${cur.withdrawBlockEnabled ? "" : " once you turn it on with /withdrawmsgon"}.\n${sent.ok ? "📩 The user got an unlock message." : "⚠️ Could not message the user (they may not have started the bot)."}`,
      );
      return;
    }
    if (!ids.includes(id)) {
      await reply(chatId, `${id} is not in the allowed list.`);
      return;
    }
    await saveSettings({ withdrawAllowIds: ids.filter((x) => x !== id) });
    await reply(chatId, `✅ ${await describeId(id)} is blocked again while the notice is ON.`);
    return;
  }

  // ---- Referral reward per friend ----
  if (cmd === "/setreferral" || cmd === "/referralbonus") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const current = await getReferralBonus();
    if (!arg) {
      await reply(
        chatId,
        `Referral reward: ${current} ${TOKEN_SYMBOL} per friend.\nChange it: /setreferral <amount>  (example: /setreferral 25)\nBack to built-in: /setreferral default`,
      );
      return;
    }
    if (arg.trim().toLowerCase() === "default") {
      await saveSettings({ referralBonus: -1 });
      await reply(chatId, `✅ Referral reward is back to the built-in ${await getReferralBonus()} ${TOKEN_SYMBOL}.`);
      return;
    }
    const amount = Number(arg.replace(",", "."));
    if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) {
      await reply(chatId, "Usage: /setreferral <amount>  (0 or more, example: /setreferral 25)");
      return;
    }
    const rounded = Math.round(amount * 1e6) / 1e6;
    await saveSettings({ referralBonus: rounded });
    await reply(
      chatId,
      `✅ Referral reward is now ${rounded} ${TOKEN_SYMBOL} per friend.${rounded === 0 ? "\n(0 means no reward is paid.)" : ""}\nThe app shows the new amount at once. Rewards already claimed are not changed; waiting rewards pay the new amount when claimed.`,
    );
    return;
  }

  // ---- Account verification: fee + on/off (owner) ----
  if (cmd === "/setverifyfee" || cmd === "/verifyfee") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    if (!arg) {
      await reply(chatId, `Verification fee: ${await getVerifyFee()} TON\nChange it: /setverifyfee <TON amount>  (example: /setverifyfee 0.5)`);
      return;
    }
    const fee = Number(arg.replace(",", "."));
    if (!Number.isFinite(fee) || fee <= 0 || fee > 10000) {
      await reply(chatId, "Usage: /setverifyfee <TON amount>  (more than 0, example: /setverifyfee 0.5)");
      return;
    }
    const rounded = Math.round(fee * 1e9) / 1e9;
    await saveSettings({ verifyFeeTon: rounded });
    await reply(
      chatId,
      `✅ Verification fee is now ${rounded} TON.\nUsers see the new fee at once. Accounts already verified stay verified. Payments already started use the old amount.`,
    );
    return;
  }

  if (cmd === "/verifyon" || cmd === "/verifyoff") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const on = cmd === "/verifyon";
    await saveSettings({ verifyEnabled: on });
    await reply(
      chatId,
      on
        ? `✅ Account verification is ON. Users must verify (${await getVerifyFee()} TON) before they can withdraw.\nTurn it off with /verifyoff`
        : "✅ Account verification is OFF. Users can withdraw without verifying, and the Verification box is hidden in the app.\nTurn it on again with /verifyon",
    );
    return;
  }

  if (cmd === "/verifystatus") {
    const s2 = await getSettings();
    await reply(
      chatId,
      [
        "Account verification",
        `Status: ${s2.verifyEnabled === false ? "OFF" : "ON"}`,
        `Fee: ${await getVerifyFee()} TON`,
        `Verified accounts: ${await countVerifiedMiners()}`,
        "",
        "/verifyon · /verifyoff · /setverifyfee <TON> (owner)",
      ].join("\n"),
    );
    return;
  }

  // ---- Welcome picture: go back to the built-in KINGY logo ----
  if (cmd === "/welcomelogo") {
    await saveSettings({ welcomeImage: "" });
    await reply(chatId, "✅ The /start welcome picture is now the KINGY logo (built in). Send /start to check it.");
    return;
  }

  // ---- KINGY price (USD) shown in the app ----
  if (cmd === "/setkingyprice" || cmd === "/kingyprice") {
    if (!arg) {
      const p = await getTokenPrice();
      await reply(
        chatId,
        `KINGY price: ${p.usd} (${p.source === "manual" ? "set by owner" : p.source === "live" ? "live from the TON market" : "fallback, live price not found"})\nSet it: /setkingyprice <USD>  ·  back to live price: /setkingyprice auto`,
      );
      return;
    }
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    if (arg.trim().toLowerCase() === "auto") {
      await saveSettings({ priceUsd: 0 });
      const p = await getTokenPrice();
      await reply(chatId, `✅ Live price is used again. Now: ${p.usd} (${p.source}).`);
      return;
    }
    const price = Number(arg.replace(",", "."));
    if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) {
      await reply(chatId, "Usage: /setkingyprice <USD per 1 KINGY>  (example: /setkingyprice 0.012)  or  /setkingyprice auto");
      return;
    }
    await saveSettings({ priceUsd: price });
    await reply(chatId, `✅ KINGY price is now ${price}. Every USD value in the app uses it.`);
    return;
  }

  // ---- Who is an admin ----
  if (cmd === "/adminlist" || cmd === "/admins") {
    const describe = async (id: number): Promise<string> => {
      const m = await getMinerByTelegram(id);
      let username = m?.username;
      let name = m?.name;
      if (!username && !name) {
        const res = await telegramCall("getChat", { chat_id: id });
        const c = res.result as { username?: string; first_name?: string; last_name?: string } | undefined;
        username = c?.username;
        name = [c?.first_name, c?.last_name].filter(Boolean).join(" ") || undefined;
      }
      return `${id} · ${username ? `@${username}` : "no username"}${name ? ` · ${name}` : ""}`;
    };
    const owner = ownerChatId();
    const records = (await listAdmins()).filter((a) => a.telegramId !== owner);
    const lines: string[] = [];
    if (owner !== null) lines.push(`👑 Owner: ${await describe(owner)}`);
    const rows = await Promise.all(records.map((a) => describe(a.telegramId)));
    rows.forEach((row, i) => lines.push(`${i + 1}. ${row}`));
    await reply(
      chatId,
      [`Admins (${records.length} + owner)`, "", ...lines, records.length ? "" : "(no extra admins yet)", "Add: /addadmin <id> · Remove: /removeadmin <id>"]
        .filter((x, i, arr) => x !== "" || arr[i - 1] !== "")
        .join("\n"),
    );
    return;
  }

  // ---- Ads (AdsGram + Monetag) ----
  if (cmd === "/ads") {
    const c = adsConfig(await getSettings());
    const modeText =
      c.mode === "both" ? "BOTH (AdsGram first, Monetag as backup)" : c.mode === "adsgram" ? "AdsGram only" : "Monetag only";
    const warn: string[] = [];
    if (c.mode !== "monetag" && !c.savedReward) warn.push("⚠️ AdsGram reward block not set: /setadsblock reward <id>");
    if (c.mode !== "monetag" && !c.savedWallet) warn.push("⚠️ AdsGram wallet block not set: /setadsblock wallet <id>");
    if (c.mode !== "adsgram" && !c.savedZone) warn.push("⚠️ Monetag zone not set: /setmonetag <zone id>");
    await reply(
      chatId,
      [
        `📺 Ads: ${c.enabled ? "ON ✅" : "OFF ⛔"}`,
        `Mode: ${modeText}`,
        "",
        `🎬 Watch-ad task: ${c.reward} ${TOKEN_SYMBOL} per ad, max ${c.dailyLimit} per day`,
        `👛 Wallet ad: ${c.walletCooldownMin < 0 ? "OFF" : c.walletCooldownMin === 0 ? "every time the Wallet opens" : `at most once every ${c.walletCooldownMin} min`}`,
        `🚀 Open ad: ${c.openAdSec > 0 ? `one ad ${c.openAdSec} seconds after the app opens` : "OFF"}`,
        `AdsGram reward block: ${c.savedReward || "not set"}`,
        `AdsGram wallet block: ${c.savedWallet || "not set"}`,
        `Monetag zone: ${c.savedZone || "not set"}`,
        ...(warn.length ? ["", ...warn] : []),
        "",
        `AdsGram Reward URL: ${c.callbackOn ? "connected ✅" : "not connected yet"}`,
        "Paste this into AdsGram → your Reward block → Edit → Reward URL:",
        adsRewardUrl(origin),
        "",
        "Keep this link private: it pays rewards.",
      ].join("\n"),
    );
    return;
  }

  if (
    cmd === "/adson" ||
    cmd === "/adsoff" ||
    cmd === "/adsmode" ||
    cmd === "/setadreward" ||
    cmd === "/setadlimit" ||
    cmd === "/setwalletad" ||
    cmd === "/setopenad" ||
    cmd === "/setadsblock" ||
    cmd === "/setmonetag"
  ) {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const value = (arg || "").trim();
    if (cmd === "/adson" || cmd === "/adsoff") {
      const on = cmd === "/adson";
      await saveSettings({ adsOff: !on });
      await reply(chatId, on ? "✅ Ads are ON in the app. Check the setup with /ads" : "⛔ Ads are OFF. Nobody sees an ad. Turn back on with /adson");
      return;
    }
    if (cmd === "/adsmode") {
      const v = value.toLowerCase();
      if (v !== "adsgram" && v !== "monetag" && v !== "both") {
        await reply(
          chatId,
          "Usage: /adsmode <adsgram|monetag|both>\n• adsgram — only AdsGram\n• monetag — only Monetag\n• both — AdsGram always first; Monetag only when AdsGram has no ad or fails",
        );
        return;
      }
      await saveSettings({ adsMode: v });
      const c = adsConfig(await getSettings());
      const missing: string[] = [];
      if (v !== "monetag" && !c.savedReward) missing.push("AdsGram reward block (/setadsblock reward <id>)");
      if (v !== "adsgram" && !c.savedZone) missing.push("Monetag zone (/setmonetag <zone id>)");
      await reply(
        chatId,
        [
          `✅ Ads mode: ${v === "both" ? "BOTH (AdsGram first, Monetag as backup)" : v === "adsgram" ? "AdsGram only" : "Monetag only"}`,
          missing.length ? `⚠️ Still missing: ${missing.join(", ")}` : "",
          c.enabled ? "" : "Ads are OFF right now — turn on with /adson",
        ]
          .filter(Boolean)
          .join("\n"),
      );
      return;
    }
    if (cmd === "/setadreward") {
      const n = Number(value.replace(",", "."));
      if (!value || !Number.isFinite(n) || n < 0 || n > 1_000_000) {
        await reply(chatId, "Usage: /setadreward <amount>  (example: /setadreward 20)");
        return;
      }
      const rounded = Math.round(n * 1e6) / 1e6;
      await saveSettings({ adReward: rounded });
      await reply(chatId, `✅ Each watched ad now pays ${rounded} ${TOKEN_SYMBOL}.`);
      return;
    }
    if (cmd === "/setadlimit") {
      const n = Number(value);
      if (!value || !Number.isInteger(n) || n < 0 || n > 500) {
        await reply(chatId, "Usage: /setadlimit <number>  (0–500, example: /setadlimit 20)");
        return;
      }
      await saveSettings({ adDailyLimit: n });
      await reply(chatId, `✅ A user can now watch ${n} paid ads per day.`);
      return;
    }
    if (cmd === "/setwalletad") {
      const off = /^off$/i.test(value);
      const n = Number(value);
      if (!value || (!off && (!Number.isInteger(n) || n < 0 || n > 1440))) {
        await reply(chatId, "Usage: /setwalletad <minutes|off>\nExample: /setwalletad 5  (0 = every time, off = no Wallet ad)");
        return;
      }
      await saveSettings({ walletAdCooldownMin: off ? -1 : n });
      await reply(
        chatId,
        off ? "✅ No ad when the Wallet opens." : n === 0 ? "✅ An ad shows every time the Wallet opens." : `✅ An ad shows when the Wallet opens, at most once every ${n} min.`,
      );
      return;
    }
    if (cmd === "/setopenad") {
      const off = /^(off|0)$/i.test(value);
      const n = Number(value);
      if (!value || (!off && (!Number.isInteger(n) || n < 1 || n > 600))) {
        await reply(chatId, "Usage: /setopenad <seconds|off>\nExample: /setopenad 7  (one ad 7 seconds after the app opens)");
        return;
      }
      await saveSettings({ openAdSec: off ? 0 : n });
      await reply(chatId, off ? "✅ No automatic ad when the app opens." : `✅ One ad plays ${n} seconds after the app opens.`);
      return;
    }
    if (cmd === "/setadsblock") {
      const [which, id] = value.split(/\s+/);
      const kind = (which || "").toLowerCase();
      if ((kind !== "reward" && kind !== "wallet") || !id || !/^(int-)?\d{1,12}$/i.test(id)) {
        await reply(chatId, "Usage: /setadsblock <reward|wallet> <id>\nExample: /setadsblock reward 62421 · /setadsblock wallet int-62423");
        return;
      }
      await saveSettings(kind === "reward" ? { adsgramRewardBlock: id } : { adsgramWalletBlock: id });
      await reply(chatId, `✅ AdsGram ${kind} block is now ${id}.`);
      return;
    }
    // /setmonetag
    if (/^off$/i.test(value)) {
      await saveSettings({ monetagZone: "" });
      await reply(chatId, "✅ Monetag zone removed.");
      return;
    }
    const zone = value.match(/\d{5,12}/)?.[0];
    if (!zone) {
      await reply(chatId, "Usage: /setmonetag <zone id>  (the number from Monetag → Telegram Mini Apps)\nRemove: /setmonetag off");
      return;
    }
    await saveSettings({ monetagZone: zone });
    await reply(chatId, `✅ Monetag zone ${zone} saved.`);
    return;
  }

  // ---- Contact Admin box in the app ----
  if (cmd === "/hidecontact" || cmd === "/showcontact") {
    const hide = cmd === "/hidecontact";
    await saveSettings({ contactHidden: hide });
    await reply(
      chatId,
      hide
        ? "🙈 The Contact Admin button and box are now HIDDEN in the app.\nShow them again with /showcontact"
        : "✅ The Contact Admin button and box are visible again.",
    );
    return;
  }

  if (cmd === "/hidetasks") {
    await saveSettings({ tasksHidden: true });
    await reply(
      chatId,
      "🙈 The Tasks section is now HIDDEN. The Tasks tab is removed from the app and tasks / daily check-in cannot be claimed.\n\nShow it again with /showtasks",
    );
    return;
  }

  if (cmd === "/showtasks") {
    await saveSettings({ tasksHidden: false });
    await reply(chatId, "✅ The Tasks section is visible again. Users get the Tasks tab back.");
    return;
  }

  if (cmd === "/maintainpopupon") {
    const text = arg.trim().slice(0, 200);
    await saveSettings({ maintenanceOn: true, maintenanceText: text });
    await reply(
      chatId,
      `🛠 Maintenance page is ON. Everyone who opens the app sees it.${text ? `\n\nYour message:\n${text}` : ""}\n\nTurn it off with /maintainpopupoff`,
    );
    return;
  }

  if (cmd === "/maintainpopupoff" || cmd === "/maomtainpopupoff") {
    await saveSettings({ maintenanceOn: false });
    await reply(chatId, "✅ Maintenance page is OFF. The app is open again.");
    return;
  }

  if (
    cmd === "/channeljoinpopupshow" ||
    cmd === "/channeljoinlist" ||
    cmd === "/channeljoinremove" ||
    cmd === "/noneedchanneljoin"
  ) {
    const cur = await getSettings();
    const list = joinListRaw(cur);
    const listText = () =>
      list.length
        ? list.map((c, i) => `${i + 1}. ${c.title ? `${c.title} — ` : ""}${c.url}`).join("\n")
        : "(no channels yet)";
    const help = [
      "Add a channel:  /channeljoinpopupshow https://t.me/yourchannel",
      "Private channel:  /channeljoinpopupshow https://t.me/+AbCd… -1001234567890",
      "Remove one:  /channeljoinremove <number>",
      "Turn the popup off:  /noneedchanneljoin",
      "The bot must be an admin of every channel.",
    ].join("\n");

    if (cmd === "/noneedchanneljoin") {
      await saveSettings({ joinEnabled: false, joinChannels: list });
      await reply(
        chatId,
        `✅ Channel join popup is OFF. Nobody needs to join to use the app.${list.length ? `\n\n${list.length} channel(s) are saved. Turn it on again with /channeljoinpopupshow.` : ""}`,
      );
      return;
    }

    if (cmd === "/channeljoinremove") {
      const n = Number(arg.trim());
      if (!Number.isInteger(n) || n < 1 || n > list.length) {
        await reply(chatId, `Usage: /channeljoinremove <number>\n\n${listText()}`);
        return;
      }
      const next = list.filter((_, i) => i !== n - 1);
      await saveSettings({ joinChannels: next, joinEnabled: next.length > 0 ? cur.joinEnabled : false });
      await reply(
        chatId,
        `✅ Removed channel ${n}.\n\n${next.length ? `Now required (${next.length}):\n${next.map((c, i) => `${i + 1}. ${c.title ? `${c.title} — ` : ""}${c.url}`).join("\n")}` : "No channels left, so the popup is OFF."}`,
      );
      return;
    }

    const [linkArg, chatArg] = arg.split(/\s+/);
    if (cmd === "/channeljoinlist" || !linkArg) {
      if (cmd === "/channeljoinpopupshow" && list.length && !cur.joinEnabled) {
        await saveSettings({ joinEnabled: true, joinChannels: list }); // no link given: switch the saved list back on
        await reply(chatId, `✅ Channel join popup is ON again.\n\nRequired (${list.length}):\n${listText()}`);
        return;
      }
      await reply(
        chatId,
        `Channel join popup: ${cur.joinEnabled ? "ON" : "OFF"}\n\nRequired (${list.length}):\n${listText()}\n\n${help}`,
      );
      return;
    }

    const parsed = parseChannelLink(linkArg);
    const chat = chatArg && /^-100\d+$/.test(chatArg) ? chatArg : parsed?.chat;
    if (!parsed || !chat) {
      await reply(
        chatId,
        parsed
          ? "That is a private invite link. Add the channel id too:\n/channeljoinpopupshow https://t.me/+AbCd… -1001234567890"
          : "That does not look like a channel link.\nExample: /channeljoinpopupshow https://t.me/yourchannel",
      );
      return;
    }
    if (list.some((c) => c.chatId === chat)) {
      await saveSettings({ joinEnabled: true, joinChannels: list });
      await reply(chatId, `That channel is already in the list.\n\nRequired (${list.length}):\n${listText()}`);
      return;
    }
    if (list.length >= 10) {
      await reply(chatId, "You can require up to 10 channels. Remove one with /channeljoinremove <number>.");
      return;
    }
    const check = await checkBotIsAdmin(chat);
    if (!check.ok) {
      await reply(chatId, `Not added.\n${check.reason ?? "Could not check the channel."}`);
      return;
    }
    const next = [...list, { url: parsed.url, chatId: chat, title: check.title }];
    await saveSettings({ joinEnabled: true, joinChannels: next });
    await reply(
      chatId,
      `✅ Channel added. The popup is ON.\n\nUsers must join all ${next.length}:\n${next.map((c, i) => `${i + 1}. ${c.title ? `${c.title} — ` : ""}${c.url}`).join("\n")}\n\nAdd more with /channeljoinpopupshow <link>.`,
    );
    return;
  }

  if (cmd === "/sendcoinuser") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const [idArg, amountArg] = arg.split(/\s+/);
    const telegramId = Number(idArg);
    const amount = Number((amountArg ?? "").replace(/,/g, ""));
    if (!Number.isInteger(telegramId) || telegramId <= 0 || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) {
      await reply(chatId, "Usage: /sendcoinuser <telegramId> <amount>\nExample: /sendcoinuser 7657544184 500");
      return;
    }
    const target = await getMinerByTelegram(telegramId);
    if (!target) {
      await reply(chatId, `No user with Telegram ID ${telegramId}. They need to open the bot with /start first.`);
      return;
    }
    const rounded = Math.round(amount * 1e6) / 1e6;
    await incMinerPool(target.id, rounded);
    await addHistory({
      id: shortId("H"),
      minerId: target.id,
      kind: "admin_credit",
      amount: rounded,
      note: `by ${from.id}`,
      createdAt: Date.now(),
    });
    const after = await getMinerByTelegram(telegramId);
    await sendTelegram("sendMessage", {
      chat_id: telegramId,
      parse_mode: "HTML",
      text: `🎁 <b>You received ${fmtAmount(rounded)} ${TOKEN_SYMBOL}!</b>\nIt has been added to your balance.`,
    });
    await reply(
      chatId,
      `✅ Sent ${fmtAmount(rounded)} ${TOKEN_SYMBOL} to ${target.name} (${telegramId}).\nTheir balance now: ${fmtAmount(after?.pool ?? target.pool + rounded)}`,
    );
    return;
  }

  if (cmd === "/verifyuser") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const telegramId = Number(arg.trim());
    if (!Number.isInteger(telegramId) || telegramId <= 0) {
      await reply(chatId, `Usage: ${cmd} <telegramId>`);
      return;
    }
    const target = await getMinerByTelegram(telegramId);
    if (!target) {
      await reply(chatId, `No user with Telegram ID ${telegramId}.`);
      return;
    }
    await setMinerFields(target.id, { accountVerified: true, verifiedAt: Date.now(), verifyTx: `manual:${from.id}` });
    await reply(chatId, `✅ ${target.name} (${telegramId}) is now verified.`);
    return;
  }

  // /unverifyuser <telegramId> [more ids]  → only these users become unverified (they must pay the fee again).
  if (cmd === "/unverifyuser") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const ids = arg
      .split(/[\s,]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (ids.length === 0 || ids.length > 50 || ids.some((x) => !/^\d+$/.test(x) || Number(x) <= 0)) {
      await reply(chatId, "Usage: /unverifyuser <telegramId> [more telegramIds, max 50]\nTo unverify everyone use: /unverifyall");
      return;
    }
    const lines: string[] = [];
    for (const raw of [...new Set(ids)]) {
      const telegramId = Number(raw);
      const target = await getMinerByTelegram(telegramId);
      if (!target) {
        lines.push(`❌ ${telegramId} — no such user`);
        continue;
      }
      const changed = await unverifyMiner(target.id);
      lines.push(
        changed
          ? `✅ ${target.name} (${telegramId}) is no longer verified.`
          : `ℹ️ ${target.name} (${telegramId}) was not verified.`,
      );
    }
    await reply(chatId, lines.join("\n"));
    return;
  }

  // /unverifyall  → EVERY verified account becomes unverified (they must pay the fee again).
  if (cmd === "/unverifyall") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const total = await countVerifiedMiners();
    if (total === 0) {
      await reply(chatId, "No verified accounts.");
      return;
    }
    // This affects every verified user, so it asks for a "yes" first.
    if (arg.trim().toLowerCase() !== "yes") {
      await reply(
        chatId,
        `⚠️ ${total} verified account${total === 1 ? "" : "s"} will become UNVERIFIED and must pay the ${await getVerifyFee()} TON fee again.\n\nTo continue send:\n/unverifyall yes`,
      );
      return;
    }
    if (bulkRunning) {
      await reply(chatId, "⏳ A bulk action is already running. Wait for its final message.");
      return;
    }
    bulkRunning = true;
    void runUnverifyAll(chatId, total)
      .catch((err) => console.error("[mtp] unverify-all crashed:", err instanceof Error ? err.message : err))
      .finally(() => {
        bulkRunning = false;
      });
    return;
  }

  if (cmd === "/admindepositmsgon" || cmd === "/admindepositmsgoff") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const on = cmd === "/admindepositmsgon";
    await saveSettings({ depositMsgToAdmins: on });
    await reply(
      chatId,
      on
        ? "✅ Deposit messages now go to the owner and all admins."
        : "✅ Deposit messages now go to the owner only. Admins will not get them.",
    );
    return;
  }

  if (cmd === "/rejectallwithdrow" || cmd === "/rejectallwithdraw") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    if (bulkRunning) {
      await reply(chatId, "⏳ A bulk action is already running. Wait for its final message.");
      return;
    }
    const total = await countByStatus("pending");
    if (total === 0) {
      await reply(chatId, "No pending withdrawals.");
      return;
    }
    // A bulk action is hard to undo, so it asks for a "yes" first.
    if (arg.trim().toLowerCase() !== "yes") {
      await reply(
        chatId,
        `⚠️ ${total} pending withdrawal${total === 1 ? "" : "s"} will be REJECTED and refunded.\n\nTo continue send:\n/rejectallwithdrow yes`,
      );
      return;
    }
    bulkRunning = true;
    // Runs in the background so Telegram's webhook call returns at once; progress is shown live in one message.
    void runRejectAll(chatId, total, from.id)
      .catch((err) => console.error("[mtp] reject-all crashed:", err instanceof Error ? err.message : err))
      .finally(() => {
        bulkRunning = false;
      });
    return;
  }

  if (cmd === "/totalusers") {
    const users = await userCounts();
    await reply(
      chatId,
      `Total: ${users.total}\nToday: ${users.today}\nLast 7 days: ${users.week}`,
    );
    return;
  }

  if (cmd === "/withdrawals") {
    const rows = await listPendingWithdrawals();
    if (!rows.length) {
      await reply(chatId, "No pending withdrawals.");
      return;
    }
    const lines = rows.slice(0, 20).map(
      (row) =>
        `${row.id}  ${fmtAmount(row.amount)} ${TOKEN_SYMBOL} (send ${fmtAmount(row.net ?? row.amount)})  ${row.minerId}\n${toFriendlyAddress(row.address)}`,
    );
    await reply(chatId, `Pending withdrawals\n\n${lines.join("\n")}`);
    return;
  }

  if (cmd === "/approvewithdraw") {
    const [wid, ...hashParts] = arg.split(/\s+/);
    if (!wid) {
      await reply(chatId, "Usage: /approvewithdraw <id> [txhash]");
      return;
    }
    const hash = hashParts.join("").trim();
    await reply(chatId, await resolveWithdrawal(wid, "approved", from.id, hash || undefined));
    return;
  }

  if (cmd === "/rejectwithdraw") {
    if (!arg) {
      await reply(chatId, "Usage: /rejectwithdraw <id>");
      return;
    }
    await reply(chatId, await resolveWithdrawal(arg.split(/\s+/)[0]!, "rejected", from.id));
    return;
  }

  if (cmd === "/withdrawsettings") {
    const r = await getWithdrawRules();
    await reply(chatId, withdrawSettingsText(r, await getVerifyFee()));
    return;
  }

  if (cmd === "/setminwithdraw" || cmd === "/setmaxwithdraw" || cmd === "/setwithdrawfee") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const value = Number(arg.replace(/,/g, ""));
    if (!arg || !Number.isFinite(value) || value < 0) {
      await reply(chatId, `Usage: ${cmd} <amount>  (a number, 0 or more)`);
      return;
    }
    const r = await getWithdrawRules();
    if (cmd === "/setminwithdraw") {
      if (value <= r.fee) {
        await reply(chatId, `Minimum must be more than the fee (${fmtAmount(r.fee)} ${TOKEN_SYMBOL}).`);
        return;
      }
      if (r.max > 0 && value > r.max) {
        await reply(chatId, `Minimum cannot be above the maximum (${fmtAmount(r.max)} ${TOKEN_SYMBOL}).`);
        return;
      }
      r.min = value;
      await saveSettings({ minWithdraw: value });
    } else if (cmd === "/setmaxwithdraw") {
      if (value > 0 && value < r.min) {
        await reply(chatId, `Maximum cannot be below the minimum (${fmtAmount(r.min)} ${TOKEN_SYMBOL}). Use 0 for no limit.`);
        return;
      }
      r.max = value;
      await saveSettings({ maxWithdraw: value });
    } else {
      if (value >= r.min) {
        await reply(chatId, `Fee must be below the minimum withdrawal (${fmtAmount(r.min)} ${TOKEN_SYMBOL}).`);
        return;
      }
      r.fee = value;
      await saveSettings({ withdrawFee: value });
    }
    await reply(chatId, `Saved.\n\n${withdrawSettingsText(r, await getVerifyFee())}`);
    return;
  }

  if (cmd === "/addadmin") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const id = Number(arg);
    if (!Number.isFinite(id) || id <= 0) {
      await reply(chatId, "Usage: /addadmin <telegramId>");
      return;
    }
    if (isOwner(id)) {
      await reply(chatId, "The owner is already an admin.");
      return;
    }
    await addAdmin({ telegramId: id, addedBy: from.id, addedAt: Date.now() });
    await reply(chatId, `Admin ${id} added.`);
    return;
  }

  if (cmd === "/removeadmin") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const id = Number(arg);
    if (!Number.isFinite(id)) {
      await reply(chatId, "Usage: /removeadmin <telegramId>");
      return;
    }
    if (isOwner(id)) {
      await reply(chatId, "The owner cannot be removed.");
      return;
    }
    const ok = await removeAdmin(id);
    await reply(chatId, ok ? `Admin ${id} removed.` : "That Telegram ID is not an admin.");
    return;
  }

  if (cmd === "/tasks") {
    const tasks = await listTasks();
    if (!tasks.length) {
      await reply(chatId, "No tasks yet. Use /addtask.");
      return;
    }
    const lines = tasks.map((t) => {
      const cd =
        t.cooldownMs === 0
          ? "one-time"
          : `${((t.cooldownMs ?? DEFAULT_TASK_COOLDOWN_MS) / 3_600_000).toFixed(1)}h cooldown`;
      return `${t.id}  [${t.category}]  ${t.title}  +${t.reward}  ${t.verification}  ${cd}`;
    });
    await reply(chatId, lines.join("\n"));
    return;
  }

  if (cmd === "/settaskcooldown") {
    const [taskId, hoursArg] = arg.split(/\s+/);
    const hours = Number(hoursArg);
    if (!taskId || !Number.isFinite(hours) || hours < 0) {
      await reply(chatId, "Usage: /settaskcooldown <id> <hours>\nUse 0 for one-time only.");
      return;
    }
    const task = await getTask(taskId);
    if (!task) {
      await reply(chatId, "Unknown task id. Use /tasks to see ids.");
      return;
    }
    task.cooldownMs = Math.round(hours * 3_600_000);
    task.updatedAt = Date.now();
    await saveTask(task);
    await reply(
      chatId,
      `Saved. ${task.title}: ${hours === 0 ? "one-time only" : `claimable again every ${hours}h`}.`,
    );
    return;
  }

  if (cmd === "/deletetask") {
    if (!arg) {
      await reply(chatId, "Usage: /deletetask <id>");
      return;
    }
    const ok = await deleteTask(arg);
    await reply(chatId, ok ? `Deleted ${arg}.` : "Task not found.");
    return;
  }

  if (cmd === "/announcement") {
    flows().set(from.id, { kind: "announce", step: "text" });
    await reply(chatId, "Send the announcement text.\n/cancel to abort.");
    return;
  }

  if (cmd === "/announcementimage") {
    flows().set(from.id, { kind: "announce_image", step: "photo" });
    await reply(chatId, "Send the image (as a photo).\n/cancel to abort.");
    return;
  }

  if (cmd === "/addtask") {
    flows().set(from.id, { kind: "addtask", step: "category" });
    await reply(chatId, "Task category?", {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Official Task", callback_data: "a:cat:official" },
            { text: "Partner Task", callback_data: "a:cat:partner" },
          ],
        ],
      },
    });
    return;
  }

  if (cmd === "/edittask") {
    if (!arg) {
      await reply(chatId, "Usage: /edittask <id>");
      return;
    }
    const task = await getTask(arg);
    if (!task) {
      await reply(chatId, "Task not found.");
      return;
    }
    flows().set(from.id, { kind: "edittask", step: "field", taskId: task.id });
    await reply(chatId, `Editing ${task.id} — ${task.title}\nChoose a field.`, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Title", callback_data: "a:ef:title" },
            { text: "Reward", callback_data: "a:ef:reward" },
          ],
          [
            { text: "Link", callback_data: "a:ef:link" },
            { text: "Detail", callback_data: "a:ef:detail" },
          ],
          [
            { text: "Category", callback_data: "a:ef:category" },
            { text: "Verification", callback_data: "a:ef:verification" },
          ],
        ],
      },
    });
    return;
  }

  if (cmd === "/setwelcome") {
    flows().set(from.id, { kind: "welcome", step: "text" });
    await reply(chatId, "Send the new /start text.\n/cancel to abort.");
    return;
  }

  if (cmd === "/nftvalues") {
    const s = await getSettings();
    const entries = Object.entries(s.nftValues ?? {});
    const lines = [
      "NFT hold values",
      `Every other NFT: ${nftDefaultFor(s) > 0 ? `${fmtAmount(nftDefaultFor(s))} ${TOKEN_SYMBOL}` : "off (NFTs without a value cannot be held)"}`,
    ];
    const builtIn = [...builtInCollectionValues()].filter(([raw]) => !(s.nftValues ?? {})[raw]);
    for (const [raw, value] of builtIn) {
      const a = parseTonAddress(raw);
      lines.push("", `Built-in collection: ${a ? friendlyTonAddress(a, true) : raw}`, `= ${fmtAmount(value)} ${TOKEN_SYMBOL}`);
    }
    for (const [raw, value] of entries) {
      const a = parseTonAddress(raw);
      lines.push("", `${a ? friendlyTonAddress(a, true) : raw}`, `= ${fmtAmount(value)} ${TOKEN_SYMBOL}`);
    }
    if (entries.length === 0) lines.push("", "No values set with /setnftvalue yet.");
    await reply(chatId, lines.join("\n"));
    return;
  }

  if (cmd === "/setnftvalue") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const [target, valueArg] = arg.split(/\s+/);
    const value = Number((valueArg ?? "").replace(/,/g, ""));
    const key = target === "default" ? "default" : normalizeTonAddress(target);
    if (!target || !key || !Number.isFinite(value) || value < 0) {
      await reply(
        chatId,
        "Usage: /setnftvalue <nft or collection address|default> <KINGY>\nExample: /setnftvalue default 50\nUse 0 to remove a value.",
      );
      return;
    }
    const current = await getSettings();
    if (key === "default") {
      await saveSettings({ nftDefaultValue: value });
      await reply(chatId, `Saved. Value of every other NFT: ${value > 0 ? `${fmtAmount(value)} ${TOKEN_SYMBOL}` : "off (only NFTs with their own value can be held)"}. Use /nftvalues to see all values.`);
      return;
    }
    // A new value REPLACES the old one: for a collection, older values of single NFTs from that
    // collection are removed too, so the new collection value really applies to all of them.
    const kind = await lookupNft(key);
    if (kind.kind === "unknown") {
      await reply(chatId, "Could not check this address on TonAPI right now. Try again in a minute.");
      return;
    }
    const next = { ...(current.nftValues ?? {}) };
    let cleared = 0;
    let unchecked = 0;
    if (kind.kind === "other") {
      const others = Object.keys(next).filter((k) => k !== key);
      await pool(others, 6, async (k) => {
        const info = await lookupNft(k);
        if (info.kind === "nft" && info.collection === key) {
          delete next[k];
          cleared += 1;
        } else if (info.kind === "unknown") {
          unchecked += 1;
        }
      });
    }
    const had = typeof next[key] === "number";
    if (value > 0) next[key] = value;
    else delete next[key];
    await saveSettings({ nftValues: next });
    await reply(
      chatId,
      [
        value > 0
          ? `✅ ${kind.kind === "nft" ? "NFT" : "Collection"} value ${had ? "replaced" : "set"}: ${fmtAmount(value)} ${TOKEN_SYMBOL}`
          : `✅ ${kind.kind === "nft" ? "NFT" : "Collection"} value removed.`,
        cleared ? `Removed ${cleared} older value${cleared === 1 ? "" : "s"} of single NFTs from this collection.` : "",
        unchecked ? `${unchecked} stored value${unchecked === 1 ? "" : "s"} could not be checked (TonAPI busy). Run the command again to finish.` : "",
        "Use /nftvalues to see all values.",
      ]
        .filter(Boolean)
        .join("\n"),
    );
    return;
  }

  if (cmd === "/clearnftvalues") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    if (arg.trim().toLowerCase() !== "yes") {
      await reply(chatId, "This removes EVERY NFT value you set (NFTs, collections and the default). The built-in values from config.ts (any NFT = 10, the built-in collection = 100) apply again.\n\nTo continue send:\n/clearnftvalues yes");
      return;
    }
    await saveSettings({ nftValues: {}, nftDefaultValue: -1 });
    await reply(chatId, "✅ Everything you set is cleared. The built-in values from config.ts apply again (any NFT = 10, the built-in collection = 100). Set new ones with /setnftvalue.");
    return;
  }

  if (cmd === "/depositsettings") {
    await reply(chatId, await depositSettingsText());
    return;
  }

  if (cmd === "/refunds") {
    const rows = await listRefundRequests();
    if (rows.length === 0) {
      await reply(chatId, "No refund requests.");
      return;
    }
    const lines = rows
      .slice(0, 20)
      .map(
        (d) =>
          `${d.id}  ${d.token === "nft" ? `NFT "${d.nftName ?? "NFT"}"` : `${fmtAmount(d.amount)} ${(d.token ?? "").toUpperCase()}`}  ${d.minerId}\n${toFriendlyAddress(d.wallet ?? "—")}`,
      );
    await reply(chatId, ["Refund requests", "", ...lines].join("\n\n"));
    return;
  }

  if (cmd === "/approverefund") {
    const [rid, ...hashParts] = arg.split(/\s+/);
    if (!rid) {
      await reply(chatId, "Usage: /approverefund <id> [txhash]");
      return;
    }
    const hash = hashParts.join("").trim();
    await reply(chatId, await resolveRefund(rid, "refunded", from.id, hash || undefined));
    return;
  }

  if (cmd === "/rejectrefund") {
    const rid = arg.split(/\s+/)[0];
    if (!rid) {
      await reply(chatId, "Usage: /rejectrefund <id>");
      return;
    }
    await reply(chatId, await resolveRefund(rid, "rejected", from.id));
    return;
  }

  if (cmd === "/setdepositaddress") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const addr = parseTonAddress(arg.trim());
    if (!addr) {
      await reply(chatId, "Usage: /setdepositaddress <TON address>\nThat is not a valid TON address.");
      return;
    }
    await saveSettings({ depositAddress: friendlyTonAddress(addr, false) });
    await reply(
      chatId,
      `Saved.\n\n${await depositSettingsText()}\n\nSend a small test deposit (for example 0.1 TON) from the Mini App first, to confirm payments are detected.`,
    );
    return;
  }

  if (cmd === "/setdepositrate") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const [tokenArg, rateArg] = arg.split(/\s+/);
    const rate = Number((rateArg ?? "").replace(/,/g, ""));
    if ((tokenArg !== "ton" && tokenArg !== "usdt") || !Number.isFinite(rate) || rate < 0) {
      await reply(
        chatId,
        "Usage: /setdepositrate <ton|usdt> <KINGY per 1 token>\nExample: /setdepositrate ton 1000\nUse 0 to close that token.",
      );
      return;
    }
    await saveSettings(tokenArg === "ton" ? { tonRate: rate } : { usdtRate: rate });
    await reply(chatId, `Saved.\n\n${await depositSettingsText()}`);
    return;
  }

  if (cmd === "/setmindeposit" || cmd === "/setmaxdeposit") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const [tokenArg, amountArg] = arg.split(/\s+/);
    const amount = Number((amountArg ?? "").replace(/,/g, ""));
    if ((tokenArg !== "ton" && tokenArg !== "usdt") || !Number.isFinite(amount) || amount < 0) {
      await reply(
        chatId,
        `Usage: ${cmd} <ton|usdt> <amount>` +
          (cmd === "/setmaxdeposit" ? "\nUse 0 for no limit." : ""),
      );
      return;
    }
    const isMax = cmd === "/setmaxdeposit";
    const patch =
      tokenArg === "ton"
        ? isMax
          ? { maxDepositTon: amount }
          : { minDepositTon: amount }
        : isMax
          ? { maxDepositUsdt: amount }
          : { minDepositUsdt: amount };
    await saveSettings(patch);
    await reply(chatId, `Saved.\n\n${await depositSettingsText()}`);
    return;
  }

  if (cmd === "/confirmdeposit") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const did = arg.split(/\s+/)[0];
    if (!did) {
      await reply(chatId, "Usage: /confirmdeposit <id>\nOnly after you have checked the payment yourself.");
      return;
    }
    await reply(chatId, await confirmDepositManually(did, from.id));
    return;
  }

  if (cmd === "/admins") {
    if (!isOwner(from.id)) {
      await reply(chatId, "Owner only.");
      return;
    }
    const rows = await listAdmins();
    const owner = ownerChatId();
    const lines = [`Owner: ${owner ?? "unset"}`, ...rows.map((r) => `Admin: ${r.telegramId}`)];
    await reply(chatId, lines.join("\n"));
    return;
  }

  void origin;
}

async function depositSettingsText(): Promise<string> {
  const d = await getDepositInfo();
  return [
    "Deposit settings",
    `Address: ${d.address || "not set (use /setdepositaddress)"}`,
    `TON: ${d.tonRate > 0 ? `1 TON = ${fmtAmount(d.tonRate)} ${TOKEN_SYMBOL}` : "closed"}`,
    `USDT: ${d.usdtRate > 0 ? `1 USDT = ${fmtAmount(d.usdtRate)} ${TOKEN_SYMBOL}` : "closed (set with /setdepositrate usdt <KINGY per 1>)"}`,
    `Minimum: ${fmtAmount(d.minTon)} TON / ${fmtAmount(d.minUsdt)} USDT`,
    `Maximum: ${d.maxTon > 0 ? `${fmtAmount(d.maxTon)} TON` : "no limit"} / ${d.maxUsdt > 0 ? `${fmtAmount(d.maxUsdt)} USDT` : "no limit"}`,
    `Status: ${d.enabled ? "open" : "closed"}`,
  ].join("\n");
}

function withdrawSettingsText(r: { min: number; max: number; fee: number }, verifyFee = 0): string {
  const example = r.min;
  return [
    "Withdraw settings",
    `Minimum: ${fmtAmount(r.min)} ${TOKEN_SYMBOL}`,
    `Maximum: ${r.max > 0 ? `${fmtAmount(r.max)} ${TOKEN_SYMBOL}` : "no limit"}`,
    `Fee: ${fmtAmount(r.fee)} ${TOKEN_SYMBOL}`,
    "",
    "NFT Holders: no maximum withdrawal (they must verify too).",
    `Everyone must verify the account first (one-time ${verifyFee} TON payment, separate from deposits) before any withdrawal.`,
    "",
    `Example: user requests ${fmtAmount(example)} → receives ${fmtAmount(Math.max(0, example - r.fee))} ${TOKEN_SYMBOL}`,
  ].join("\n");
}

async function continueFlow(message: TgMessage, flow: Flow, origin: string) {
  const uid = message.from!.id;
  const chatId = message.chat.id;

  if (flow.kind === "withdraw_hash") {
    const raw = (message.text || "").trim();
    const skip = raw.toLowerCase() === "skip";
    if (!skip && (raw.length < 8 || raw.length > 128 || /\s/.test(raw))) {
      await reply(chatId, "That does not look like a TX hash. Send it again, or type skip.\n/cancel to abort.");
      return;
    }
    flows().delete(uid);
    await reply(chatId, await resolveWithdrawal(flow.id, "approved", uid, skip ? undefined : raw));
    if (flow.messageId) await clearButtons(flow.chatId, flow.messageId);
    return;
  }

  if (flow.kind === "refund_hash") {
    const raw = (message.text || "").trim();
    const skip = raw.toLowerCase() === "skip";
    if (!skip && (raw.length < 8 || raw.length > 128 || /\s/.test(raw))) {
      await reply(chatId, "That does not look like a TX hash. Send it again, or type skip.\n/cancel to abort.");
      return;
    }
    flows().delete(uid);
    await reply(chatId, await resolveRefund(flow.id, "refunded", uid, skip ? undefined : raw));
    if (flow.messageId) await clearButtons(flow.chatId, flow.messageId);
    return;
  }

  if (flow.kind === "announce") {
    if (flow.step === "text") {
      if (!message.text) {
        await reply(chatId, "Send the announcement as text.");
        return;
      }
      flow.text = message.text;
      flow.step = "button";
      flows().set(uid, flow);
      await askButton(chatId);
      return;
    }
    if (flow.step === "btntext") {
      flow.btnText = (message.text || "").slice(0, 64);
      flow.step = "btnurl";
      flows().set(uid, flow);
      await reply(chatId, "Send the button URL.");
      return;
    }
    if (flow.step === "btnurl") {
      flow.btnUrl = (message.text || "").trim();
      flow.step = "dest";
      flows().set(uid, flow);
      await askDest(chatId);
    }
    return;
  }

  if (flow.kind === "announce_image") {
    if (flow.step === "photo") {
      const fileId = largestPhoto(message);
      if (!fileId) {
        await reply(chatId, "Send the image as a photo (not a file).");
        return;
      }
      flow.image = fileId;
      flow.step = "caption";
      flows().set(uid, flow);
      await reply(chatId, "Send a caption, or tap Skip.", {
        reply_markup: { inline_keyboard: [[{ text: "Skip", callback_data: "a:skip" }]] },
      });
      return;
    }
    if (flow.step === "caption") {
      flow.text = message.text || message.caption || "";
      flow.step = "button";
      flows().set(uid, flow);
      await askButton(chatId);
      return;
    }
    if (flow.step === "btntext") {
      flow.btnText = (message.text || "").slice(0, 64);
      flow.step = "btnurl";
      flows().set(uid, flow);
      await reply(chatId, "Send the button URL.");
      return;
    }
    if (flow.step === "btnurl") {
      flow.btnUrl = (message.text || "").trim();
      flow.step = "dest";
      flows().set(uid, flow);
      await askDest(chatId);
    }
    return;
  }

  if (flow.kind === "addtask") {
    if (flow.step === "title") {
      flow.title = (message.text || "").slice(0, 80);
      flow.step = "reward";
      flows().set(uid, flow);
      await reply(chatId, "Reward amount (KINGY number).");
      return;
    }
    if (flow.step === "reward") {
      const n = Number(message.text);
      if (!Number.isFinite(n) || n <= 0) {
        await reply(chatId, "Send a positive number.");
        return;
      }
      flow.reward = n;
      flow.step = "link";
      flows().set(uid, flow);
      await reply(chatId, "Task link (https:// or t.me/…).");
      return;
    }
    if (flow.step === "link") {
      flow.link = (message.text || "").trim();
      flow.step = "verify";
      flows().set(uid, flow);
      await reply(chatId, "Verification type?", {
        reply_markup: {
          inline_keyboard: [
            [{ text: "Join Channel (verified)", callback_data: "a:ver:join_channel" }],
            [{ text: "React to Latest Post (timer)", callback_data: "a:ver:react_latest" }],
            [{ text: "Timer + Claim", callback_data: "a:ver:timer_claim" }],
          ],
        },
      });
      return;
    }
    if (flow.step === "channel") {
      flow.channelId = (message.text || "").trim() || process.env.CHANNEL_ID;
      flow.step = "confirm";
      flows().set(uid, flow);
      await confirmTask(chatId, flow);
    }
    return;
  }

  if (flow.kind === "edittask" && flow.step === "value") {
    flow.value = message.text || "";
    flow.step = "confirm";
    flows().set(uid, flow);
    await reply(chatId, `Set ${flow.field} to:\n${flow.value}\n\nConfirm?`, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Save", callback_data: "a:yes" },
            { text: "Cancel", callback_data: "a:no" },
          ],
        ],
      },
    });
    return;
  }

  if (flow.kind === "welcome") {
    if (flow.step === "text") {
      flow.text = message.text || "";
      flow.step = "image";
      flows().set(uid, flow);
      await reply(chatId, "Send a photo for /start, or tap Skip.", {
        reply_markup: { inline_keyboard: [[{ text: "Skip", callback_data: "a:skip" }]] },
      });
      return;
    }
    if (flow.step === "image") {
      const fileId = largestPhoto(message);
      if (fileId) flow.image = fileId;
      flow.step = "button";
      flows().set(uid, flow);
      await reply(chatId, "Send the Open App button label.");
      return;
    }
    if (flow.step === "button") {
      flow.button = (message.text || "Open KINGY Miner").slice(0, 32);
      flow.step = "confirm";
      flows().set(uid, flow);
      await reply(chatId, `Save welcome message?\n\n${flow.text}\nButton: ${flow.button}`, {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Save", callback_data: "a:yes" },
              { text: "Cancel", callback_data: "a:no" },
            ],
          ],
        },
      });
    }
  }
  void origin;
}

async function continueFlowCallback(cb: TgCallback, data: string, origin: string) {
  const uid = cb.from.id;
  const chatId = cb.message?.chat.id ?? uid;
  const flow = flows().get(uid);
  if (!flow) {
    await reply(chatId, "No active flow. Start again.");
    return;
  }

  if (data === "no") {
    flows().delete(uid);
    await reply(chatId, "Cancelled.");
    return;
  }

  if (flow.kind === "announce" || flow.kind === "announce_image") {
    if (data === "skip" && flow.kind === "announce_image" && flow.step === "caption") {
      flow.step = "button";
      flows().set(uid, flow);
      await askButton(chatId);
      return;
    }
    if (flow.step === "button") {
      if (data === "btn:yes") {
        flow.step = "btntext";
        flows().set(uid, flow);
        await reply(chatId, "Send the button label.");
        return;
      }
      if (data === "btn:no") {
        flow.step = "dest";
        flows().set(uid, flow);
        await askDest(chatId);
        return;
      }
    }
    if (flow.step === "dest" && (data === "d:users" || data === "d:channel" || data === "d:both")) {
      flow.dest = data.slice(2) as Dest;
      flow.step = "confirm";
      flows().set(uid, flow);
      await reply(chatId, previewAnnounce(flow), {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Send now", callback_data: "a:yes" },
              { text: "Cancel", callback_data: "a:no" },
            ],
          ],
        },
      });
      return;
    }
    if (data === "yes" && flow.step === "confirm") {
      if (bulkRunning) {
        await reply(chatId, "⏳ Another bulk action is running. Wait for its final message, then tap Send now again.");
        return;
      }
      flows().delete(uid);
      bulkRunning = true;
      void runAnnounce(flow, origin, chatId)
        .catch((err) => console.error("[mtp] announcement crashed:", err instanceof Error ? err.message : err))
        .finally(() => {
          bulkRunning = false;
        });
      return;
    }
  }

  if (flow.kind === "addtask") {
    if (data.startsWith("cat:")) {
      flow.category = data.slice(4) as TaskCategory;
      flow.step = "title";
      flows().set(uid, flow);
      await reply(chatId, "Task title?");
      return;
    }
    if (data.startsWith("ver:")) {
      flow.verification = data.slice(4) as TaskVerification;
      if (flow.verification === "join_channel") {
        flow.step = "channel";
        flows().set(uid, flow);
        await reply(
          chatId,
          `Channel ID for getChatMember check?\nSend @username or numeric id, or tap Use default.`,
          {
            reply_markup: {
              inline_keyboard: [[{ text: "Use default CHANNEL_ID", callback_data: "a:chdef" }]],
            },
          },
        );
        return;
      }
      flow.step = "confirm";
      flows().set(uid, flow);
      await confirmTask(chatId, flow);
      return;
    }
    if (data === "chdef") {
      flow.channelId = process.env.CHANNEL_ID;
      flow.step = "confirm";
      flows().set(uid, flow);
      await confirmTask(chatId, flow);
      return;
    }
    if (data === "yes" && flow.step === "confirm") {
      const task = await persistNewTask(flow);
      flows().delete(uid);
      await reply(chatId, `Task ${task.id} created.`);
      return;
    }
  }

  if (flow.kind === "edittask") {
    if (data.startsWith("ef:")) {
      flow.field = data.slice(3) as typeof flow.field;
      flow.step = "value";
      flows().set(uid, flow);
      if (flow.field === "category") {
        await reply(chatId, "Pick a category.", {
          reply_markup: {
            inline_keyboard: [
              [
                { text: "Official", callback_data: "a:ev:official" },
                { text: "Partner", callback_data: "a:ev:partner" },
              ],
            ],
          },
        });
        return;
      }
      if (flow.field === "verification") {
        await reply(chatId, "Pick verification.", {
          reply_markup: {
            inline_keyboard: [
              [{ text: "Join Channel", callback_data: "a:ev:join_channel" }],
              [{ text: "React to Latest Post", callback_data: "a:ev:react_latest" }],
              [{ text: "Timer + Claim", callback_data: "a:ev:timer_claim" }],
            ],
          },
        });
        return;
      }
      await reply(chatId, `Send the new ${flow.field}.`);
      return;
    }
    if (data.startsWith("ev:")) {
      flow.value = data.slice(3);
      flow.step = "confirm";
      flows().set(uid, flow);
      await reply(chatId, `Set ${flow.field} to ${flow.value}?`, {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "Save", callback_data: "a:yes" },
              { text: "Cancel", callback_data: "a:no" },
            ],
          ],
        },
      });
      return;
    }
    if (data === "yes" && flow.step === "confirm" && flow.field && flow.value !== undefined) {
      const task = await getTask(flow.taskId);
      if (!task) {
        flows().delete(uid);
        await reply(chatId, "Task not found.");
        return;
      }
      if (flow.field === "reward") task.reward = Number(flow.value) || task.reward;
      else if (flow.field === "category") task.category = flow.value as TaskCategory;
      else if (flow.field === "verification") task.verification = flow.value as TaskVerification;
      else if (flow.field === "title") task.title = flow.value;
      else if (flow.field === "link") task.link = flow.value;
      else if (flow.field === "detail") task.detail = flow.value;
      task.updatedAt = Date.now();
      await saveTask(task);
      flows().delete(uid);
      await reply(chatId, `Updated ${task.id}.`);
      return;
    }
  }

  if (flow.kind === "welcome") {
    if (data === "skip" && flow.step === "image") {
      flow.step = "button";
      flows().set(uid, flow);
      await reply(chatId, "Send the Open App button label.");
      return;
    }
    if (data === "yes" && flow.step === "confirm") {
      await saveSettings({
        welcomeText: flow.text || (await getSettings()).welcomeText,
        welcomeImage: flow.image,
        welcomeButton: flow.button || "Open KINGY Miner",
      });
      flows().delete(uid);
      await reply(chatId, "Welcome message saved. /start will use it immediately.");
    }
  }
}

function askButton(chatId: number) {
  return reply(chatId, "Add an inline button?", {
    reply_markup: {
      inline_keyboard: [
        [
          { text: "Yes", callback_data: "a:btn:yes" },
          { text: "No", callback_data: "a:btn:no" },
        ],
      ],
    },
  });
}

function askDest(chatId: number) {
  return reply(chatId, "Where should this go?", {
    reply_markup: {
      inline_keyboard: [
        [{ text: "Send to users", callback_data: "a:d:users" }],
        [{ text: "Post to channel", callback_data: "a:d:channel" }],
        [{ text: "Both", callback_data: "a:d:both" }],
      ],
    },
  });
}

function previewAnnounce(flow: Extract<Flow, { kind: "announce" | "announce_image" }>) {
  return [
    flow.image ? "Image: yes" : "Image: no",
    `Text: ${flow.text || "(none)"}`,
    flow.btnText ? `Button: ${flow.btnText} → ${flow.btnUrl}` : "Button: none",
    `Destination: ${flow.dest}`,
  ].join("\n");
}

function announceMarkup(flow: Extract<Flow, { kind: "announce" | "announce_image" }>) {
  if (flow.btnText && flow.btnUrl) {
    return { inline_keyboard: [[{ text: flow.btnText, url: flow.btnUrl }]] };
  }
  return undefined;
}

async function runAnnounce(
  flow: Extract<Flow, { kind: "announce" | "announce_image" }>,
  _origin: string,
  reportChat: number,
) {
  const dest = flow.dest || "users";
  const markup = announceMarkup(flow);
  const limiter = makeLimiter(BULK_MSG_PER_SEC);
  const startedAt = Date.now();
  let sent = 0;
  let failed = 0;
  let channelNote = "";

  if (dest === "channel" || dest === "both") {
    const channel = process.env.CHANNEL_ID;
    if (!channel) {
      channelNote = "Channel: CHANNEL_ID is not set, skipped.";
    } else {
      const ok = await sendContent(limiter, channel, flow, markup);
      channelNote = ok ? "Channel: posted ✅" : "Channel: could not post ❌";
    }
  }

  const ids = dest === "users" || dest === "both" ? await listTelegramIds() : [];
  const total = ids.length;
  const live = await startLive(
    reportChat,
    `⏳ Sending announcement…\n${bar(0, total)}\n0 / ${total}${channelNote ? `\n${channelNote}` : ""}`,
  );
  const render = (final: boolean) => {
    const done = sent + failed;
    const elapsed = secs(Date.now() - startedAt);
    const speed = elapsed > 0 ? done / elapsed : 0;
    const left = Math.max(0, total - done);
    return [
      final ? "✅ Announcement finished" : "⏳ Sending announcement…",
      bar(done, total),
      `Delivered: ${sent}`,
      `Not delivered (blocked / left): ${failed}`,
      final ? "" : `Left: ${left}${speed > 0 ? ` · ~${clock(Math.ceil(left / speed))}` : ""}`,
      `Speed: ${speed.toFixed(1)} msg/s · Time: ${clock(elapsed)}`,
      channelNote,
    ]
      .filter(Boolean)
      .join("\n");
  };
  const stopTicker = every(1500, () => void live.update(render(false)));
  try {
    await pool(ids, 25, async (id) => {
      const ok = await sendContent(limiter, id, flow, markup);
      if (ok) sent += 1;
      else failed += 1;
    });
  } finally {
    stopTicker();
  }
  await live.update(render(true), true);
}

async function sendContent(
  limiter: Limiter,
  chatId: number | string,
  flow: Extract<Flow, { kind: "announce" | "announce_image" }>,
  markup: unknown,
): Promise<boolean> {
  if (flow.image) {
    return sendPaced(limiter, "sendPhoto", {
      chat_id: chatId,
      photo: flow.image,
      caption: flow.text || undefined,
      reply_markup: markup,
    });
  }
  return sendPaced(limiter, "sendMessage", {
    chat_id: chatId,
    text: flow.text || " ",
    reply_markup: markup,
  });
}

function confirmTask(chatId: number, flow: Extract<Flow, { kind: "addtask" }>) {
  return reply(
    chatId,
    [
      "Create task?",
      `Category: ${flow.category}`,
      `Title: ${flow.title}`,
      `Reward: ${flow.reward} ${TOKEN_SYMBOL}`,
      `Link: ${flow.link}`,
      `Verify: ${flow.verification}`,
      flow.verification === "join_channel" ? `Channel: ${flow.channelId || process.env.CHANNEL_ID || "unset"}` : "",
      flow.verification === "react_latest" ? `Claim wait: ${REACT_CLAIM_MS / 1000}s (not a verified reaction)` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Create", callback_data: "a:yes" },
            { text: "Cancel", callback_data: "a:no" },
          ],
        ],
      },
    },
  );
}

async function persistNewTask(flow: Extract<Flow, { kind: "addtask" }>): Promise<TaskDef> {
  const now = Date.now();
  const settings = await getSettings();
  let link = flow.link || "";
  if (flow.verification === "react_latest" && settings.latestPostUrl) {
    link = settings.latestPostUrl;
  }
  const task: TaskDef = {
    id: shortId("T", 5),
    category: flow.category || "official",
    title: flow.title || "Task",
    detail:
      flow.verification === "join_channel"
        ? "Verified via Telegram membership"
        : flow.verification === "react_latest"
          ? "Open the latest post, wait 15s, then claim"
          : "Open the link, wait 15s, then claim",
    reward: flow.reward || 0,
    link,
    verification: flow.verification || "timer_claim",
    channelId: flow.channelId,
    createdAt: now,
    updatedAt: now,
  };
  await saveTask(task);
  return task;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
