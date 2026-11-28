import {
  DAILY_BONUS,
  getLevel,
  LEVELS,
  levelFromBalance,
  makeRefCode,
  MIN_WITHDRAW,
  MTP_PER_TH_PER_DAY,
  ratePerSecond,
  DEFAULT_TASK_COOLDOWN_MS,
  REACT_CLAIM_MS,
  REFERRAL_BONUS,
  SQUAD_COMMISSION,
  TOKEN_SYMBOL,
  WITHDRAW_FEE,
  DEFAULT_WITHDRAW_NOTICE,
  DEFAULT_WELCOME_BUTTON,
  AD_DAILY_LIMIT_DEFAULT,
  AD_GAP_MS,
  AD_MIN_WATCH_MS,
  AD_REWARD_DEFAULT,
  ADSGRAM_REWARD_BLOCK,
  ADSGRAM_WALLET_BLOCK,
  WALLET_AD_COOLDOWN_MIN_DEFAULT,
  OPEN_AD_SEC_DEFAULT,
  MINI_APP_SHORT_NAME,
} from "./config";
import { getDepositInfo } from "./deposit.server";
import {
  withdrawDoneUser,
  withdrawPendingAdmin,
  withdrawPendingUser,
  withdrawRejectedUser,
} from "./messages.server";
import { dayKey, isTonAddress, shortId, toFriendlyAddress } from "./ids";
import {
  addHistory,
  addWithdrawal,
  claimAdSlot,
  claimDailySlot,
  claimTaskSlot,
  markAdStart,
  takeAdStart,
  incMinerFields,
  incMinerPool,
  markReferralPaid,
  persistMiner,
  settleWithdrawal,
  spendMinerPool,
  initSquadSince,
  squadRateRows,
  takeCommissionCas,
  type SquadRateRow,
  takeUnclaimed,
  countActiveNftHolds,
  getMiner,
  getMinerByRef,
  getMinerByTelegram,
  getSettings,
  getVerifyFee,
  getTask,
  getWithdrawal,
  leaderboard,
  listAdmins,
  listDeposits,
  listHistory,
  listSquad,
  listTasks,
  listWithdrawals,
  networkStats,
  saveMiner,
  saveSettings,
  updateReactLatestLinks,
} from "./store.server";
import { getTokenUsd } from "./price.server";
import { WELCOME_LOGO_BASE64 } from "./welcome-logo";
import {
  botUsername,
  isChannelMember,
  isInJoinChannel,
  ownerChatId,
  sendLogoPhoto,
  sendTelegram,
  telegramCall,
} from "./telegram.server";
import type {
  AdsMode,
  AdsView,
  AppSettings,
  JoinChannel,
  JoinChannelView,
  BootResult,
  Miner,
  MinerView,
  SquadMember,
  Withdrawal,
} from "./types";

// Safety net: drop any Mongo `_id` (ObjectId) before data goes to the client.
// ObjectId cannot be serialized by TanStack Start server functions.
function plain<T>(row: T): T {
  if (!row || typeof row !== "object") return row;
  const { _id, ...rest } = row as Record<string, unknown>;
  void _id;
  return rest as T;
}

/** Trim float noise: 430.0000001 -> 430, 12.5 -> 12.5 */
export function fmtAmount(n: number): string {
  return String(Math.round(n * 1e6) / 1e6);
}

/** Current withdraw rules. Owner can change them from the bot (/setminwithdraw etc). */
// The balance seen when a miner was loaded. persist() saves only the DIFFERENCE, so a deposit or a
// claim happening at the same moment can never be overwritten by a stale copy.
const poolSeen = new WeakMap<Miner, number>();
async function persist(miner: Miner): Promise<void> {
  await persistMiner(miner, poolSeen.get(miner) ?? miner.pool);
  poolSeen.set(miner, miner.pool);
}

/** Required channels, ignoring the on/off switch. Older single-channel settings still work. */
export function joinListRaw(s: AppSettings): JoinChannel[] {
  if (s.joinChannels) return s.joinChannels;
  return s.joinUrl && s.joinChatId ? [{ url: s.joinUrl, chatId: s.joinChatId }] : [];
}

/** Channels the user must join right now (empty when the popup is off). */
export function joinList(s: AppSettings): JoinChannel[] {
  return s.joinEnabled ? joinListRaw(s) : [];
}

async function missingChannels(telegramId: number | undefined, list: JoinChannel[]): Promise<number> {
  if (!telegramId) return list.length;
  const results = await Promise.all(list.map((ch) => isInJoinChannel(telegramId, ch.chatId)));
  return results.filter((ok) => !ok).length;
}

/** Maintenance page + channel-join popup are also enforced here, not only on screen. */
async function guard(miner: Miner, opts: { allowJoinBypass?: boolean } = {}): Promise<void> {
  const s = await getSettings();
  if (s.maintenanceOn) throw new Error("KINGY Miner is under maintenance. Please try again soon.");
  const list = joinList(s);
  if (!opts.allowJoinBypass && list.length && (await missingChannels(miner.telegramId, list)) > 0) {
    throw new Error("Join all the required channels first.");
  }
}

// Network totals and the leaderboard scan the whole miners collection. They change slowly, so
// compute them once a minute for everybody instead of on every screen refresh of every user.
let netCache: { stats: { miners: number; ths: number }; board: Miner[]; at: number } | null = null;
async function networkSnapshot() {
  if (netCache && Date.now() - netCache.at < 60_000) return netCache;
  const [stats, board] = await Promise.all([networkStats(), leaderboard(10)]);
  netCache = { stats, board, at: Date.now() };
  return netCache;
}

export async function getWithdrawRules(): Promise<{ min: number; max: number; fee: number }> {
  const s = await getSettings();
  return {
    min: s.minWithdraw ?? MIN_WITHDRAW,
    max: s.maxWithdraw ?? 0,
    fee: s.withdrawFee ?? WITHDRAW_FEE,
  };
}

function accrue(miner: Miner, now = Date.now()): Miner {
  if (!miner.mining || miner.level < 1) {
    miner.lastAccruedAt = now;
    return miner;
  }
  const ths = getLevel(miner.level).ths;
  const days = Math.max(0, now - miner.lastAccruedAt) / 86_400_000;
  miner.unclaimed += days * ths * MTP_PER_TH_PER_DAY;
  miner.lastAccruedAt = now;
  miner.level = levelFromBalance(miner.pool, true);
  miner.peakLevel = Math.max(miner.peakLevel ?? 0, miner.level);
  return miner;
}

function bumpEarnings(miner: Miner, amount: number) {
  if (amount <= 0) return;
  const key = dayKey();
  miner.earningsByDay = { ...miner.earningsByDay, [key]: (miner.earningsByDay?.[key] ?? 0) + amount };
}

function newMiner(id: string, name: string, extra: Partial<Miner> = {}): Miner {
  const now = Date.now();
  return {
    id,
    name: name.slice(0, 24) || "Miner",
    pool: 0,
    holding: 0,
    unclaimed: 0,
    lastAccruedAt: now,
    mining: false,
    level: 0,
    refCode: makeRefCode(),
    referralPaid: false,
    squadCount: 0,
    squadEarned: 0,
    completedTasks: [],
    taskStarts: {},
    accountVerified: false,
    dailyStreak: 0,
    dailyBest: 0,
    earningsByDay: {},
    createdAt: now,
    claimedTotal: 0,
    withdrawnTotal: 0,
    ...extra,
  };
}

function earningsSeries(miner: Miner) {
  const out: { day: string; amount: number }[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const key = dayKey(Date.now() - i * 86_400_000);
    out.push({ day: key.slice(5), amount: miner.earningsByDay?.[key] ?? 0 });
  }
  return out;
}

export async function notifyStaff(body: Record<string, unknown>): Promise<void> {
  const ids = new Set<number>();
  const owner = ownerChatId();
  if (owner) ids.add(owner);
  for (const admin of await listAdmins()) ids.add(admin.telegramId);
  await Promise.all(
    [...ids].map((chatId) => sendTelegram("sendMessage", { chat_id: chatId, ...body })),
  );
}

export async function loadOrCreateMiner(opts: {
  minerId: string;
  telegramId?: number;
  name?: string;
  username?: string;
  startParam?: string;
}): Promise<Miner> {
  let miner: Miner | null = null;
  if (opts.telegramId) miner = await getMinerByTelegram(opts.telegramId);
  if (!miner) miner = await getMiner(opts.minerId);
  if (!miner) {
    miner = newMiner(opts.minerId, opts.name || "Miner", {
      telegramId: opts.telegramId,
      username: opts.username,
    });
    const raw = (opts.startParam || "").replace(/^ref_/i, "").trim();
    const code = raw.toUpperCase().startsWith("MTP_")
      ? raw.toUpperCase()
      : raw
        ? `MTP_${raw.toUpperCase()}`
        : "";
    if (code && code !== miner.refCode) {
      const parent = await getMinerByRef(code);
      if (parent && parent.id !== miner.id) {
        miner.referredBy = parent.refCode;
      }
    }
    await saveMiner(miner);
  } else {
    if (opts.telegramId && miner.telegramId !== opts.telegramId) {
      miner.telegramId = opts.telegramId;
    }
    if (opts.name) miner.name = opts.name.slice(0, 24);
    if (opts.username) miner.username = opts.username;
    poolSeen.set(miner, miner.pool);
    accrue(miner);
    await persist(miner);
  }
  return miner;
}

/** KINGY paid per referral: the admin's /setreferral value, else the built-in default. */
export async function getReferralBonus(): Promise<number> {
  const v = (await getSettings()).referralBonus;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : REFERRAL_BONUS;
}

async function notifyReferral(miner: Miner): Promise<void> {
  if (miner.referralPaid || miner.referralNotified || !miner.referredBy) return;
  const parent = await getMinerByRef(miner.referredBy);
  if (!parent || parent.id === miner.id) return;
  miner.referralNotified = true;
  miner.referralPending = true;
  await incMinerFields(parent.id, { squadCount: 1 });
  await persist(miner);
  if (!parent.telegramId) return;
  const uname = miner.username ? `@${miner.username}` : "—";
  const webAppUrl = process.env.WEBAPP_URL || "";
  const bonusNow = await getReferralBonus();
  await sendTelegram("sendMessage", {
    chat_id: parent.telegramId,
    text: [
      "✅ A referral has been qualified and is now Active! 🎉",
      "",
      `👤 Name: ${miner.name}`,
      `🔗 Username: ${uname}`,
      `🆔 Telegram ID: ${miner.telegramId ?? "—"}`,
      "",
      `Go to the Friends section and claim your ${bonusNow} ${TOKEN_SYMBOL} reward.`,
    ].join("\n"),
    ...(webAppUrl
      ? { reply_markup: { inline_keyboard: [[{ text: "Claim Reward", web_app: { url: `${webAppUrl}?tab=squad` } }]] } }
      : {}),
  });
}

/** Claims every referral reward this miner has waiting (one press for the whole list). */
export async function claimPendingReferrals(minerId: string): Promise<MinerView> {
  const parent = await mustMiner(minerId);
  await guard(parent, { allowJoinBypass: true });
  if (!parent.refCode) return toView(parent);
  const squad = await listSquad(parent.refCode);
  const pending = squad.filter((child) => child.referralPending && !child.referralPaid);
  let total = 0;
  const bonus = await getReferralBonus();
  for (const child of pending) {
    // Atomic: only the first request can mark this child as paid, so a reward is never paid twice.
    if (!(await markReferralPaid(child.id))) continue;
    parent.pool += bonus;
    parent.squadEarned += bonus;
    total += bonus;
    await addHistory({
      id: shortId("H"),
      minerId: parent.id,
      kind: "referral_bonus",
      amount: bonus,
      note: child.name,
      createdAt: Date.now(),
    });
  }
  if (total > 0) {
    bumpEarnings(parent, total);
    await persist(parent);
  }
  return toView(parent);
}

/** Moves the accrued 10% squad commission into the withdrawable pool. */
export async function claimSquadCommission(minerId: string): Promise<MinerView> {
  const parent = await mustMiner(minerId);
  await guard(parent, { allowJoinBypass: true });
  const now = Date.now();
  const rows = parent.refCode ? await squadRateRows(parent.refCode) : [];
  const accrued = squadAccrual(rows, parent.squadSince ?? now, now).amount;
  // Atomic: only one request can move the marker forward, so the same commission is never paid twice.
  const stored = await takeCommissionCas(minerId, parent.squadSince, now);
  if (stored === null) throw new Error("Please tap again.");
  const total = stored + accrued;
  if (total <= 0) throw new Error("Nothing to claim yet.");
  const fresh = await mustMiner(minerId);
  fresh.pool += total;
  fresh.squadEarned += total;
  bumpEarnings(fresh, total);
  await persist(fresh);
  squadRowsCache.delete(parent.refCode);
  return toView(fresh);
}

export async function claimReferralBonus(
  parentTelegramId: number,
  childMinerId: string,
): Promise<string> {
  const child = await getMiner(childMinerId);
  if (!child?.referredBy) return "Invite not found.";
  if (child.referralPaid) return "Already claimed.";
  const parent = await getMinerByTelegram(parentTelegramId);
  if (!parent || parent.refCode !== child.referredBy) return "This invite is not yours.";
  if (!(await markReferralPaid(child.id))) return "Already claimed.";
  const bonus = await getReferralBonus();
  poolSeen.set(parent, parent.pool);
  accrue(parent);
  parent.pool += bonus;
  parent.squadEarned += bonus;
  bumpEarnings(parent, bonus);
  await persist(parent);
  await addHistory({
    id: shortId("H"),
    minerId: parent.id,
    kind: "referral_bonus",
    amount: bonus,
    note: child.name,
    createdAt: Date.now(),
  });
  return `+${bonus} ${TOKEN_SYMBOL} added to your pool.`;
}

/**
 * Squad commission is a live accrual: every mining friend adds 10% of their own mining speed to the
 * parent, second by second, from the later of "parent since" and the moment that friend started mining.
 */
function squadAccrual(rows: SquadRateRow[], from: number, now: number): { amount: number; rate: number } {
  let amount = 0;
  let rate = 0;
  for (const c of rows) {
    if (!c.mining) continue;
    const r = ratePerSecond(getLevel(c.level).ths) * SQUAD_COMMISSION;
    rate += r;
    const start = Math.max(from, c.miningStartedAt ?? c.createdAt ?? from);
    if (now > start) amount += (r * (now - start)) / 1000;
  }
  return { amount, rate };
}

// Parents with a big squad are looked at often; keep their numbers for a few seconds.
const squadRowsCache = new Map<string, { rows: SquadRateRow[]; at: number }>();
async function cachedSquadRows(refCode: string): Promise<SquadRateRow[]> {
  const hit = squadRowsCache.get(refCode);
  if (hit && Date.now() - hit.at < 15_000) return hit.rows;
  const rows = await squadRateRows(refCode);
  squadRowsCache.set(refCode, { rows, at: Date.now() });
  if (squadRowsCache.size > 2000) squadRowsCache.delete(squadRowsCache.keys().next().value as string);
  return rows;
}

async function toView(miner: Miner): Promise<MinerView> {
  accrue(miner);
  const ths = getLevel(miner.level).ths;
  const next =
    miner.mining && miner.level < LEVELS.length - 1
      ? LEVELS[miner.level + 1]!
      : miner.mining
        ? null
        : (LEVELS[1] ?? null);
  // Start every independent read at once: each round trip to the database is slow, so they must overlap.
  const settingsNow = await getSettings();
  const squadMinersP = miner.refCode ? listSquad(miner.refCode) : Promise.resolve([]);
  const squadRowsP =
    miner.refCode && miner.squadCount > 0 ? cachedSquadRows(miner.refCode) : null;
  const channelsP = Promise.all(
    joinList(settingsNow).map(async (ch) => ({
      url: ch.url,
      title: ch.title || ch.url.replace("https://t.me/", "@"),
      joined: miner.telegramId ? await isInJoinChannel(miner.telegramId, ch.chatId) : false,
    })),
  );
  const restP = Promise.all([
    networkSnapshot(),
    listWithdrawals(miner.id),
    listTasks(),
    listDeposits(miner.id),
    botUsername(),
    getWithdrawRules(),
    getDepositInfo(),
    listHistory(miner.id, ["referral_bonus", "squad_commission"], 30),
    countActiveNftHolds(miner.id),
  ]);
  // If one read fails first, the others must not become "unhandled" rejections.
  for (const p of [squadMinersP, squadRowsP, channelsP, restP]) p?.catch(() => undefined);
  const squadMiners = await squadMinersP;
  const squad: SquadMember[] = squadMiners.map((row) => ({
    id: row.id,
    name: row.name,
    level: row.level,
    mining: row.mining,
    pendingClaim: Boolean(row.referralPending && !row.referralPaid),
    qualified: Boolean(row.referralNotified),
  }));
  const now = Date.now();
  // The commission pool is real and live: stored amount + what the squad has generated since the marker.
  let squadAccrued = 0;
  let squadRatePerSecond = 0;
  if (miner.refCode && (miner.squadCount > 0 || squadMiners.length > 0)) {
    if (miner.squadSince === undefined) {
      await initSquadSince(miner.id, now);
      miner.squadSince = now;
    }
    const live = squadAccrual(await (squadRowsP ?? cachedSquadRows(miner.refCode)), miner.squadSince, now);
    squadAccrued = live.amount;
    squadRatePerSecond = live.rate;
  }
  const [{ stats, board }, withdrawals, tasks, deposits, uname, rules, depositInfo, history, nftHolds] =
    await restP;
  // Verified = paid the account verification fee (VERIFY_FEE_TON). Deposits and NFT holds do NOT
  // verify an account: everyone must pay the fee before withdrawing. NFT Holders only skip the maximum.
  const isHolder = nftHolds > 0;
  const verifiedBadge = Boolean(miner.accountVerified);
  const verifyEnabled = settingsNow.verifyEnabled !== false;
  const verifyRequired = verifyEnabled && !verifiedBadge;
  const verifyPendingId =
    deposits.find((row) => row.purpose === "verify" && (row.status === "pending" || row.status === "expired"))?.id ??
    null;
  // The join popup is controlled with /channeljoinpopupshow and /noneedchanneljoin.
  const channels: JoinChannelView[] = await channelsP;
  const channelMember = channels.every((c) => c.joined);
  const chUrl = (channels.find((c) => !c.joined) ?? channels[0])?.url ?? "";
  const refShort = miner.refCode.replace(/^MTP_/, "");
  // The link opens the Mini App straight away (no bot chat first). The code arrives as start_param
  // "ref_<code>" and is read in loadOrCreateMiner. Old ?start=ref_ links keep working in the bot.
  const inviteLink = uname
    ? `https://t.me/${uname}/${MINI_APP_SHORT_NAME}?startapp=ref_${refShort}`
    : miner.refCode;
  return {
    miner: plain(miner),
    unclaimed: miner.unclaimed,
    ths,
    ratePerSecond: ratePerSecond(ths),
    nextLevel: next
      ? { level: next.level, name: next.name, hold: next.hold, ths: next.ths }
      : null,
    usdPrice: await getTokenUsd(),
    minWithdraw: rules.min,
    maxWithdraw: isHolder ? 0 : rules.max,
    withdrawFee: rules.fee,
    deposit: depositInfo,
    nftHolds,
    commissionUnclaimed: (miner.commissionUnclaimed ?? 0) + squadAccrued,
    squadRatePerSecond,
    commissionAsOf: now,
    peakLevel: Math.max(miner.peakLevel ?? 0, miner.level),
    currentLevelHold: getLevel(miner.level).hold,
    todayEarnings: miner.earningsByDay?.[dayKey()] ?? 0,
    verifiedBadge,
    verifyRequired,
    verifyFeeTon: await getVerifyFee(),
    verifyEnabled,
    contactHidden: Boolean(settingsNow.contactHidden),
    referralBonus: await getReferralBonus(),
    verifyOpen: Boolean(depositInfo.address),
    verifyPendingId,
    referralHistory: history.map((row) => plain(row)),
    networkMiners: stats.miners,
    networkThs: stats.ths,
    squad,
    withdrawals: withdrawals.map((row) => plain(row)),
    deposits: deposits.filter((row) => row.purpose !== "verify").map((row) => plain(row)),
    leaderboard: board.map((row) => ({
      id: row.id,
      name: row.name,
      level: row.level,
      ths: getLevel(row.level).ths,
      claimedTotal: row.claimedTotal,
    })),
    tasks: settingsNow.tasksHidden ? [] : tasks.map((row) => plain(row)),
    tasksHidden: Boolean(settingsNow.tasksHidden),
    invitePath: `?startapp=ref_${refShort}`,
    inviteLink,
    channelMember,
    channelUrl: chUrl,
    channels,
    withdrawNotice: settingsNow.withdrawBlockEnabled && !(miner.telegramId && settingsNow.withdrawAllowIds?.includes(miner.telegramId)) ? settingsNow.withdrawBlockText || DEFAULT_WITHDRAW_NOTICE : "",
    maintenance: settingsNow.maintenanceOn ? { text: settingsNow.maintenanceText ?? "" } : null,
    dailyReady: !miner.lastDailyAt || now - miner.lastDailyAt >= 86_400_000,
    earningsSeries: earningsSeries(miner),
    ads: adsView(settingsNow, miner),
  };
}

/** The app view for a miner that was just loaded (saves reading the same miner again). */
export async function viewOfMiner(miner: Miner): Promise<MinerView> {
  return toView(miner);
}

export async function getView(minerId: string): Promise<MinerView | null> {
  const miner = await getMiner(minerId);
  if (!miner) return null;
  return toView(miner);
}

export async function connectWallet(
  minerId: string,
  provider: string,
  address: string,
): Promise<MinerView> {
  const miner = await mustMiner(minerId);
  if (!isTonAddress(address)) throw new Error("That is not a TON wallet address.");
  miner.wallet = address.trim();
  miner.walletProvider = provider.slice(0, 48);
  await persist(miner);
  return toView(miner);
}

export async function disconnectWallet(minerId: string): Promise<MinerView> {
  const miner = await mustMiner(minerId);
  miner.wallet = undefined;
  miner.walletProvider = undefined;
  await persist(miner);
  return toView(miner);
}

export async function startMining(minerId: string): Promise<MinerView> {
  const miner = await mustMiner(minerId);
  await guard(miner);
  if (!miner.wallet) throw new Error("Connect a TON wallet before mining.");
  miner.mining = true;
  miner.miningStartedAt = Date.now();
  miner.level = levelFromBalance(miner.pool, true);
  miner.lastAccruedAt = Date.now();
  await notifyReferral(miner);
  await persist(miner);
  return toView(miner);
}

export async function claim(minerId: string): Promise<MinerView> {
  const miner = await mustMiner(minerId);
  await guard(miner);
  // Atomic: this empties `unclaimed` in one step, so two taps at once cannot both be paid.
  const prior = await takeUnclaimed(minerId);
  if (!prior) throw new Error("Miner not found.");
  const settled = accrue({ ...prior });
  const amount = settled.unclaimed;
  if (amount <= 0) throw new Error("Nothing to claim yet.");
  const fresh = await mustMiner(minerId);
  fresh.pool += amount;
  fresh.claimedTotal += amount;
  bumpEarnings(fresh, amount);
  await persist(fresh);
  return toView(fresh);
}

/** The Tasks section can be hidden by an admin; then nothing in it can be used. */
async function requireTasksOpen(): Promise<void> {
  if ((await getSettings()).tasksHidden) throw new Error("Tasks are not available right now.");
}

export async function startTask(minerId: string, taskId: string): Promise<MinerView> {
  await requireTasksOpen();
  const miner = await mustMiner(minerId);
  const task = await getTask(taskId);
  if (!task) throw new Error("Unknown task.");
  const cooldown = task.cooldownMs ?? DEFAULT_TASK_COOLDOWN_MS;
  const lastClaim = miner.taskClaims?.[task.id];
  if (lastClaim !== undefined) {
    if (cooldown <= 0) throw new Error("Task already completed.");
    const nextAt = lastClaim + cooldown;
    if (Date.now() < nextAt) throw new Error(`Come back in ${formatWaitMs(nextAt - Date.now())}.`);
  }
  miner.taskStarts = { ...miner.taskStarts, [task.id]: Date.now() };
  await persist(miner);
  return toView(miner);
}

function formatWaitMs(ms: number): string {
  if (ms >= 3_600_000) return `${Math.ceil(ms / 3_600_000)}h`;
  return `${Math.max(1, Math.ceil(ms / 60_000))}m`;
}

export async function completeTask(minerId: string, taskId: string): Promise<MinerView> {
  await requireTasksOpen();
  const miner = await mustMiner(minerId);
  await guard(miner);
  const task = await getTask(taskId);
  if (!task) throw new Error("Unknown task.");

  const cooldown = task.cooldownMs ?? DEFAULT_TASK_COOLDOWN_MS;
  const lastClaim = miner.taskClaims?.[task.id];
  if (lastClaim !== undefined) {
    if (cooldown <= 0) throw new Error("Task already completed.");
    const nextAt = lastClaim + cooldown;
    if (Date.now() < nextAt) {
      throw new Error(`Come back in ${formatWaitMs(nextAt - Date.now())}.`);
    }
  }

  if (task.verification === "join_channel") {
    if (!miner.telegramId) {
      throw new Error("Open KINGY Miner inside Telegram to verify this task.");
    }
    const ok = await isChannelMember(miner.telegramId, task.channelId || process.env.CHANNEL_ID);
    if (!ok) throw new Error("Join the channel first, then claim.");
  } else {
    const started = miner.taskStarts?.[task.id];
    if (!started || Date.now() - started < REACT_CLAIM_MS) {
      throw new Error("Open the link and wait 15 seconds before claiming.");
    }
  }

  const now = Date.now();
  // Atomic: the first request takes the slot, a second parallel one is refused.
  if (!(await claimTaskSlot(minerId, task.id, now, cooldown))) {
    throw new Error("This task was already claimed.");
  }
  miner.taskClaims = { ...miner.taskClaims, [task.id]: now };
  if (!miner.completedTasks.includes(task.id)) {
    miner.completedTasks = [...miner.completedTasks, task.id];
  }
  // Each claim needs a fresh "open the link, wait 15s" before it can be claimed again.
  if (miner.taskStarts?.[task.id]) {
    const { [task.id]: _drop, ...rest } = miner.taskStarts;
    miner.taskStarts = rest;
  }
  miner.pool += task.reward;
  miner.claimedTotal += task.reward;
  bumpEarnings(miner, task.reward);
  await persist(miner);
  return toView(miner);
}

export async function claimDaily(minerId: string): Promise<MinerView> {
  await requireTasksOpen();
  const miner = await mustMiner(minerId);
  await guard(miner);
  const now = Date.now();
  const previous = miner.lastDailyAt;
  if (!(await claimDailySlot(minerId, now))) {
    throw new Error("Daily bonus already claimed. Come back tomorrow.");
  }
  miner.lastDailyAt = previous;
  const withinStreak = miner.lastDailyAt && now - miner.lastDailyAt < 86_400_000 * 2;
  miner.dailyStreak = withinStreak ? (miner.dailyStreak || 0) + 1 : 1;
  miner.dailyBest = Math.max(miner.dailyBest || 0, miner.dailyStreak);
  miner.lastDailyAt = now;
  miner.pool += DAILY_BONUS;
  miner.claimedTotal += DAILY_BONUS;
  bumpEarnings(miner, DAILY_BONUS);
  miner.lastDailyAt = now;
  await persist(miner);
  return toView(miner);
}

export async function withdraw(minerId: string, amount: number): Promise<MinerView> {
  const miner = await mustMiner(minerId);
  await guard(miner);
  const blockSettings = await getSettings();
  if (blockSettings.withdrawBlockEnabled && !(miner.telegramId && blockSettings.withdrawAllowIds?.includes(miner.telegramId))) {
    throw new Error(blockSettings.withdrawBlockText || DEFAULT_WITHDRAW_NOTICE);
  }
  accrue(miner);
  if (!miner.wallet) throw new Error("Connect a TON wallet first.");
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Enter an amount.");
  amount = Math.round(amount * 1e6) / 1e6;
  const holder = (await countActiveNftHolds(miner.id)) > 0; // NFT Holders: no maximum (still must verify)
  // Withdrawals need a verified account: only the one-time verification payment counts.
  if (blockSettings.verifyEnabled !== false && !miner.accountVerified) {
    throw new Error(`Verify your account (${await getVerifyFee()} TON) before requesting a withdrawal.`);
  }
  const rules = await getWithdrawRules();
  if (amount < rules.min) {
    throw new Error(`Minimum ${fmtAmount(rules.min)}`);
  }
  if (!holder && rules.max > 0 && amount > rules.max) {
    throw new Error(`Maximum withdrawal is ${fmtAmount(rules.max)} ${TOKEN_SYMBOL}.`);
  }
  if (amount <= rules.fee) {
    throw new Error(
      `Amount must be more than the ${fmtAmount(rules.fee)} ${TOKEN_SYMBOL} withdrawal fee.`,
    );
  }
  const fee = rules.fee;
  const net = Math.round((amount - fee) * 1e6) / 1e6;
  const row = {
    id: shortId("W"),
    minerId: miner.id,
    amount,
    fee,
    net,
    address: miner.wallet,
    status: "pending" as const,
    createdAt: Date.now(),
  };
  // Atomic: the balance is only taken if it is all still there, so two taps at once cannot both succeed.
  if (!(await spendMinerPool(miner.id, amount))) throw new Error("Not enough pool balance.");
  await addWithdrawal(row);
  await incMinerFields(miner.id, { withdrawnTotal: amount });
  if (miner.telegramId) {
    await sendTelegram("sendMessage", {
      chat_id: miner.telegramId,
      parse_mode: "HTML",
      text: withdrawPendingUser(row),
    });
  }
  await notifyStaff({
    parse_mode: "HTML",
    text: withdrawPendingAdmin(row, { name: miner.name, id: miner.telegramId ?? miner.id }, holder ? "Verified, NFT Holder (no max limit)" : "Verified"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: "Approve + TX hash", callback_data: `w:tx:${row.id}` },
          { text: "Approve", callback_data: `w:ok:${row.id}` },
        ],
        [{ text: "Reject", callback_data: `w:no:${row.id}` }],
      ],
    },
  });
  return toView(await mustMiner(miner.id));
}

export async function resolveWithdrawal(
  id: string,
  action: "approved" | "rejected",
  by: number,
  txHash?: string,
): Promise<string> {
  const existing = await getWithdrawal(id);
  if (!existing) return "Withdrawal not found.";
  if (existing.status !== "pending") return `Already ${existing.status}.`;
  const hash = txHash?.trim();
  // Atomic: only the first approve/reject of a pending request wins (two admins cannot both act).
  const row = await settleWithdrawal(id, {
    status: action,
    settledAt: Date.now(),
    resolvedBy: by,
    ...(action === "approved" && hash ? { txHash: hash.slice(0, 128) } : {}),
  });
  if (!row) return "Already handled.";
  const miner = await getMiner(row.minerId);
  if (action === "rejected") {
    await incMinerPool(row.minerId, row.amount); // atomic refund
    await incMinerFields(row.minerId, { withdrawnTotal: -row.amount });
  }
  if (miner?.telegramId) {
    await sendTelegram("sendMessage", {
      chat_id: miner.telegramId,
      parse_mode: "HTML",
      text: action === "approved" ? withdrawDoneUser(row) : withdrawRejectedUser(row),
    });
  }
  return action === "approved"
    ? `Approved ${row.id}${row.txHash ? " with TX hash" : ""}.`
    : `Rejected ${row.id} and refunded.`;
}

/**
 * Fast reject for the bulk command: settles + refunds in the database but does NOT message the user
 * (the bulk command sends those messages at Telegram's own speed limit). Returns the row to notify.
 */
export async function rejectWithdrawalQuiet(
  id: string,
  by: number,
): Promise<{ done: boolean; telegramId?: number; row?: Withdrawal }> {
  const row = await settleWithdrawal(id, { status: "rejected", settledAt: Date.now(), resolvedBy: by });
  if (!row) return { done: false };
  const [miner] = await Promise.all([
    getMiner(row.minerId),
    incMinerPool(row.minerId, row.amount), // atomic refund
    incMinerFields(row.minerId, { withdrawnTotal: -row.amount }),
  ]);
  return { done: true, telegramId: miner?.telegramId, row };
}

export async function checkChannel(minerId: string): Promise<MinerView> {
  const miner = await mustMiner(minerId);
  return toView(miner);
}

export async function refreshLatestPost(url: string): Promise<number> {
  const n = await updateReactLatestLinks(url);
  await saveSettings({ latestPostUrl: url, latestPostAt: Date.now() });
  return n;
}

export async function welcomePayload(webAppUrl: string) {
  const settings = await getSettings();
  return {
    text: settings.welcomeText,
    image: settings.welcomeImage,
    button: settings.welcomeButton || DEFAULT_WELCOME_BUTTON,
    webAppUrl,
  };
}

export async function sendWelcome(chatId: number, webAppUrl: string): Promise<void> {
  const w = await welcomePayload(webAppUrl);
  const tab = (name: string) => ({
    url: `${webAppUrl}${webAppUrl.includes("?") ? "&" : "?"}tab=${name}`,
  });
  const markup = {
    inline_keyboard: [
      [{ text: w.button, web_app: { url: webAppUrl } }],
      [
        { text: "⚡ Boost", web_app: tab("boost") },
        { text: "👝 Wallet", web_app: tab("wallet") },
      ],
      [{ text: "👥 Invite friends", web_app: tab("squad") }],
    ],
  };
  // A photo caption can hold 1024 characters; longer texts go as a normal message instead.
  if (w.text.length <= 1024) {
    if (w.image) {
      // A picture the admin set with /setwelcome.
      const sent = await telegramCall("sendPhoto", {
        chat_id: chatId,
        photo: w.image,
        caption: w.text,
        reply_markup: markup,
      });
      if (sent.ok) return;
    } else if (await sendLogoPhoto(chatId, WELCOME_LOGO_BASE64, w.text, markup)) {
      // Otherwise the KINGY logo that is built into the code.
      return;
    }
  }
  await telegramCall("sendMessage", {
    chat_id: chatId,
    text: w.text,
    reply_markup: markup,
  });
}

export type AccessOk = Extract<BootResult, { access: "ok" }>;

async function mustMiner(minerId: string): Promise<Miner> {
  const miner = await getMiner(minerId);
  if (!miner) throw new Error("Miner not found.");
  // Remember the balance as it is right now. persist() saves only the change from this number, so a
  // claim or a task reward is added to the balance (and a deposit made at the same moment is kept).
  poolSeen.set(miner, miner.pool);
  accrue(miner);
  return miner;
  }


// ---- Rewarded ads (AdsGram + Monetag) ----
// /adsmode picks the network: adsgram, monetag or both (both = AdsGram always first, Monetag only when
// AdsGram has no ad). One automatic ad plays X seconds after the app opens (/setopenad, default 7). AdsGram can also call our Reward URL (/api/adsgram): once it has done that one
// time, only that server-to-server call pays AdsGram ads, so nobody can fake one from the app.
// Every paid ad goes through one atomic gate: a daily limit and a short gap between ads.

/** The ad settings as they are right now (admin values or the built-in defaults). */
export function adsConfig(s: AppSettings) {
  const mode: AdsMode = s.adsMode === "adsgram" || s.adsMode === "monetag" ? s.adsMode : "both";
  const reward = typeof s.adReward === "number" && s.adReward >= 0 ? s.adReward : AD_REWARD_DEFAULT;
  const dailyLimit =
    typeof s.adDailyLimit === "number" && s.adDailyLimit >= 0 ? Math.floor(s.adDailyLimit) : AD_DAILY_LIMIT_DEFAULT;
  const walletCooldownMin =
    typeof s.walletAdCooldownMin === "number" ? s.walletAdCooldownMin : WALLET_AD_COOLDOWN_MIN_DEFAULT;
  const openAdSec =
    typeof s.openAdSec === "number" && s.openAdSec >= 0 ? Math.floor(s.openAdSec) : OPEN_AD_SEC_DEFAULT;
  const savedReward = s.adsgramRewardBlock || ADSGRAM_REWARD_BLOCK;
  const savedWallet = s.adsgramWalletBlock || ADSGRAM_WALLET_BLOCK;
  const savedZone = s.monetagZone || "";
  const useAdsgram = mode !== "monetag";
  const useMonetag = mode !== "adsgram";
  return {
    enabled: !s.adsOff,
    mode,
    reward,
    dailyLimit,
    walletCooldownMin,
    openAdSec,
    savedReward,
    savedWallet,
    savedZone,
    // What the app gets: an empty id means "do not use this network".
    rewardBlock: useAdsgram ? savedReward : "",
    walletBlock: useAdsgram ? savedWallet : "",
    monetagZone: useMonetag ? savedZone : "",
    callbackOn: Boolean(s.adsgramCallbackAt),
  };
}

function adsView(s: AppSettings, miner: Miner): AdsView {
  const c = adsConfig(s);
  return {
    enabled: c.enabled,
    mode: c.mode,
    reward: c.reward,
    dailyLimit: c.dailyLimit,
    todayCount: miner.adDay === dayKey() ? (miner.adCount ?? 0) : 0,
    rewardBlock: c.rewardBlock,
    walletBlock: c.walletBlock,
    walletCooldownMin: c.walletCooldownMin,
    openAdSec: c.openAdSec,
    monetagZone: c.monetagZone,
  };
}

/** Pays one ad if the gate lets it through. Returns false when the limit or the gap stops it. */
async function payAd(minerId: string, reward: number, limit: number): Promise<boolean> {
  const now = Date.now();
  if (!(await claimAdSlot(minerId, dayKey(now), limit, now, AD_GAP_MS))) return false;
  if (reward > 0) {
    const fresh = await mustMiner(minerId); // read again: the gate just changed adCount / lastAdAt
    fresh.pool += reward;
    fresh.claimedTotal += reward;
    bumpEarnings(fresh, reward);
    await persist(fresh);
  }
  return true;
}

/** The app is about to show a rewarded ad. */
export async function startAd(minerId: string): Promise<void> {
  await requireTasksOpen();
  const c = adsConfig(await getSettings());
  if (!c.enabled || (!c.rewardBlock && !c.monetagZone)) throw new Error("Ads are not available right now.");
  const miner = await mustMiner(minerId);
  await guard(miner);
  const used = miner.adDay === dayKey() ? (miner.adCount ?? 0) : 0;
  if (used >= c.dailyLimit) throw new Error("Daily ad limit reached. Come back tomorrow.");
  await markAdStart(minerId, Date.now());
}

/** The app says the ad was watched to the end. */
export async function claimAd(minerId: string, source: "adsgram" | "monetag"): Promise<MinerView> {
  await requireTasksOpen();
  const c = adsConfig(await getSettings());
  if (!c.enabled) throw new Error("Ads are not available right now.");
  const miner = await mustMiner(minerId);
  await guard(miner);
  const startedAt = await takeAdStart(minerId);
  const watched = Date.now() - startedAt;
  if (!startedAt || watched > 15 * 60_000) throw new Error("Ad not found. Please watch the ad again.");
  if (watched < AD_MIN_WATCH_MS) throw new Error("Please watch the whole ad.");
  if (source === "monetag" && !c.monetagZone) throw new Error("Ad not found. Please watch the ad again.");
  if (source === "adsgram" && !c.rewardBlock) throw new Error("Ad not found. Please watch the ad again.");
  // AdsGram pays through its Reward URL once that is set up: the app only refreshes then.
  const paidByCallback = source === "adsgram" && c.callbackOn;
  if (!paidByCallback && !(await payAd(minerId, c.reward, c.dailyLimit))) {
    const after = await getMiner(minerId);
    const used = after?.adDay === dayKey() ? (after.adCount ?? 0) : 0;
    throw new Error(
      used >= c.dailyLimit ? "Daily ad limit reached. Come back tomorrow." : "Please wait a few seconds before the next ad.",
    );
  }
  const view = await getView(minerId);
  if (!view) throw new Error("Miner not found.");
  return view;
}

/** AdsGram's server called our Reward URL for this Telegram user. */
export async function payAdFromCallback(telegramId: number): Promise<"paid" | "limit" | "unknown" | "off"> {
  const settings = await getSettings();
  const c = adsConfig(settings);
  if (!settings.adsgramCallbackAt) await saveSettings({ adsgramCallbackAt: Date.now() });
  if (!c.enabled || !c.rewardBlock) return "off";
  const minerId = `tg_${telegramId}`;
  if (!(await getMiner(minerId))) return "unknown";
  return (await payAd(minerId, c.reward, c.dailyLimit)) ? "paid" : "limit";
}
