export const APP_NAME = "KINGY Miner";
export const TOKEN_SYMBOL = "KINGY";
export const TOKEN_NAME = "KINGY";
/** KINGY jetton master address on the TON network (shown in the Wallet tab with a copy button). */
export const TOKEN_ADDRESS = "EQC-tdRjjoYMz3MXKW4pj95bNZgvRyWwZ23Jix3ph7guvHxJ";
/** The bot username (without @). BOT_USERNAME in the environment overrides it. */
export const BOT_USERNAME = "KingyMiner_bot";
/** Short name of the Mini App in BotFather (/newapp): invite links open https://t.me/<bot>/<this> directly. */
export const MINI_APP_SHORT_NAME = "app";
export const TOTAL_SUPPLY = 10_000_000_000;
/** Fallback KINGY price in USD, used only while the live price cannot be loaded and no price was set with /setkingyprice. */
export const KINGY_USD = 0.0274;
/**
 * KINGY is worth about 9x more than the token these amounts were first tuned for ($0.003).
 * Every default amount below (levels, mining rate, bonuses, deposit rate, minimum withdrawal)
 * is multiplied by this, so users get a small number of tokens that is worth the same in USD.
 * Change this ONE number to rescale everything at once.
 */
export const AMOUNT_SCALE = 0.1;
const scaled = (n: number): number => Math.round(n * AMOUNT_SCALE * 1e6) / 1e6;
export const MIN_WITHDRAW = scaled(500);
export const DEFAULT_WITHDRAW_NOTICE = "Withdrawals are temporarily unavailable. Please try again later.";
export const WITHDRAW_FEE = 0;
// Deposits (TON / USDT -> pool). Rates can be changed by the owner from the bot.
export const ADMIN_CONTACT_URL = "https://t.me/assistant_bd";
export const DEPOSIT_TON_RATE = scaled(1000); // KINGY added per 1 TON
// NFT hold: what an NFT adds to the pool when the owner has not set a value with /setnftvalue.
// Any NFT is worth NFT_DEFAULT_VALUE; NFTs of the collections below are worth more.
export const NFT_DEFAULT_VALUE = 10;
export const NFT_COLLECTION_VALUES: Record<string, number> = {
  "EQCUnrf-3yZwDEaanuXDtzFtqNWqKdQ1saAUD7rkyCtiNKFY": 100,
};
// Every NFT from these collections is always shown pinned at the top of "Your NFTs", ahead of
// everything else, no matter what its pool value is (even if a future /setnftvalue change makes some
// other NFT worth more). Add more collection addresses here if needed later.
export const PINNED_NFT_COLLECTIONS: string[] = [
  "EQCUnrf-3yZwDEaanuXDtzFtqNWqKdQ1saAUD7rkyCtiNKFY",
];
export const MIN_DEPOSIT_TON = 0.1;
export const MIN_DEPOSIT_USDT = 0.1;
export const DEPOSIT_TTL_MS = 30 * 60 * 1000; // how long a deposit waits for its payment
export const USDT_JETTON_MASTER = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
// Account verification: a one-time on-chain payment (in TON) to the deposit wallet. Unverified accounts cannot withdraw.
export const VERIFY_FEE_TON = 0.5;
export const REFERRAL_BONUS = scaled(100);
export const SQUAD_COMMISSION = 0.1;
export const MTP_PER_TH_PER_DAY = scaled(48);
export const DAILY_BONUS = scaled(8);
export const REACT_CLAIM_MS = 15_000;
export const DEFAULT_TASK_COOLDOWN_MS = 24 * 60 * 60 * 1000; // used when a task has no cooldownMs set
export const TASKS_REFRESH_MS = 3 * 60 * 60 * 1000;

export type MinerLevel = {
  level: number;
  name: string;
  ths: number;
  hold: number;
};

// Levels 1-10 are the original hand-tuned curve (unchanged, so existing miners keep the
// same numbers). Levels 11-1000 continue smoothly from the level-10 anchor with a power
// curve that grows more slowly at high levels, so hold requirements stay finite and
// TH/s never explodes.
// Levels 0-18 are fixed to match the reference curve exactly. Levels 19-1000 continue on
// a fitted curve (hold ~ a*(L+c)^p, ths ~ linear in L) whose parameters were regressed
// against ~100 reference data points spanning level 20-148; it tracks the reference within
// about 1-3% across that whole range, and extrapolates smoothly beyond it.
const HAND_TUNED: MinerLevel[] = [
  { level: 0, name: "Idle Node", ths: 0, hold: 0 },
  { level: 1, name: "Starter Rig", ths: 0.2, hold: 0 },
  { level: 2, name: "Rig 2", ths: 0.24, hold: 101 },
  { level: 3, name: "Rig 3", ths: 0.27, hold: 102 },
  { level: 4, name: "Rig 4", ths: 0.31, hold: 105 },
  { level: 5, name: "Rig 5", ths: 0.35, hold: 109 },
  { level: 6, name: "Rig 6", ths: 0.38, hold: 113 },
  { level: 7, name: "Rig 7", ths: 0.42, hold: 118 },
  { level: 8, name: "Rig 8", ths: 0.46, hold: 123 },
  { level: 9, name: "Rig 9", ths: 0.49, hold: 130 },
  { level: 10, name: "Rig 10", ths: 0.53, hold: 137 },
  { level: 11, name: "Rig 11", ths: 0.56, hold: 144 },
  { level: 12, name: "Rig 12", ths: 0.6, hold: 153 },
  { level: 13, name: "Rig 13", ths: 0.64, hold: 161 },
  { level: 14, name: "Rig 14", ths: 0.67, hold: 171 },
  { level: 15, name: "Rig 15", ths: 0.71, hold: 181 },
  { level: 16, name: "Rig 16", ths: 0.75, hold: 192 },
  { level: 17, name: "Rig 17", ths: 0.78, hold: 203 },
  { level: 18, name: "Rig 18", ths: 0.82, hold: 215 },
];

const MAX_LEVEL = 1000;
const CURVE_FROM = 19; // levels below this use HAND_TUNED; from here on, the fitted formula
const HOLD_A = 0.2695;
const HOLD_C = 12.026;
const HOLD_P = 1.96248;
const THS_A = 0.03637;
const THS_C = 4.5107;
const THS_P = 1.00033;

const TIER_NAMES = [
  "Nova",
  "Pulse",
  "Fusion",
  "Quantum",
  "Photon",
  "Tesla",
  "Cosmic",
  "Vertex",
  "Omega",
  "Genesis",
] as const;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function generateLevel(level: number): MinerLevel {
  if (level < CURVE_FROM) {
    const row = HAND_TUNED[level]!;
    return { ...row, hold: round2(row.hold * AMOUNT_SCALE) };
  }
  const ths = round2(THS_A * (level + THS_C) ** THS_P);
  const hold = round2(HOLD_A * (level + HOLD_C) ** HOLD_P * AMOUNT_SCALE);
  const tier = TIER_NAMES[Math.floor((level - 1) / 100) % TIER_NAMES.length];
  return { level, name: `${tier} Rig ${level}`, ths, hold };
}

export const LEVELS: MinerLevel[] = Array.from({ length: MAX_LEVEL + 1 }, (_, level) =>
  generateLevel(level),
);

export const DEFAULT_WELCOME = [
  "⛏ Welcome to KINGY Miner! ⛏",
  "",
  "🔌 Connect a TON wallet and start mining KINGY for free.",
  "⚡ Your balance raises your level and your TH/s automatically.",
  "🎯 Complete tasks and claim a daily bonus.",
  "👥 Invite friends: 10 KINGY each, plus a 10% lifetime squad commission.",
  "💸 Withdraw straight to your TON wallet.",
  "",
  "Mine. Hold. Level up. 👇",
].join("\n");

export const DEFAULT_WELCOME_BUTTON = "🚀 Open KINGY Miner";

/** Level is now driven directly by the pool balance -- no separate staking/holding step. */
export function levelFromBalance(balance: number, started: boolean): number {
  if (!started) return 0;
  let level = 1;
  // LEVELS is sorted and hold requirements are non-decreasing, so this can stop early
  // instead of scanning all 1000 rows on every accrue() call.
  for (const row of LEVELS) {
    if (row.level < 1) continue;
    if (balance < row.hold) break;
    level = row.level;
  }
  return level;
}

export function getLevel(level: number): MinerLevel {
  return LEVELS[Math.max(0, Math.min(level, LEVELS.length - 1))] ?? LEVELS[0]!;
}

export function ratePerSecond(ths: number): number {
  return (ths * MTP_PER_TH_PER_DAY) / 86_400;
}

export function makeRefCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `MTP_${out}`;
}

// ---- Ads (AdsGram + Monetag), the same way as Holder Miner ----
// Built in, so nothing has to be set by hand; the bot can still change them: /setadsblock reward <id>,
// /setadsblock wallet <id>, /setmonetag <zone>. No Reward URL is needed in AdsGram.
/** AdsGram "Reward" block: shown when the user taps Claim or Withdraw. */
export const ADSGRAM_REWARD_BLOCK = "63392";
/** AdsGram "Interstitial" block: shown when the user opens the Wallet (at most once per /setwalletad minutes). */
export const ADSGRAM_WALLET_BLOCK = "int-63393";
/** KINGY per watched ad (/setadreward). */
export const AD_REWARD_DEFAULT = 20;
/** Rewarded ads a user can watch per day (/setadlimit). */
export const AD_DAILY_LIMIT_DEFAULT = 20;
/** Minutes between two Wallet ads for the same user (/setwalletad). 0 = every time. */
export const WALLET_AD_COOLDOWN_MIN_DEFAULT = 5;
/** Seconds after the Mini App opens before one automatic ad (/setopenad). 0 = off. */
export const OPEN_AD_SEC_DEFAULT = 7;
/** A rewarded ad must have been open at least this long before the app may claim it. */
export const AD_MIN_WATCH_MS = 8_000;
/** Shortest time between two paid ads for the same user. */
export const AD_GAP_MS = 15_000;
