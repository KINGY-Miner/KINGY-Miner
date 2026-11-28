export type WithdrawalStatus = "pending" | "approved" | "rejected";

export type Withdrawal = {
  id: string;
  minerId: string;
  amount: number;
  address: string;
  status: WithdrawalStatus;
  createdAt: number;
  settledAt?: number;
  resolvedBy?: number;
  /** Fee kept by the platform (older rows have none = 0). */
  fee?: number;
  /** Amount the user actually receives = amount - fee (older rows: = amount). */
  net?: number;
  /** Admin-provided transaction hash, set when the withdrawal is completed. */
  txHash?: string;
};

export type TaskCategory = "official" | "partner";
export type TaskVerification = "join_channel" | "react_latest" | "timer_claim";

export type TaskDef = {
  id: string;
  category: TaskCategory;
  title: string;
  detail: string;
  reward: number;
  link: string;
  verification: TaskVerification;
  channelId?: string;
  createdAt: number;
  updatedAt: number;
  /** Milliseconds before this task can be claimed again. 0 = one-time only. Missing = DEFAULT_TASK_COOLDOWN_MS. */
  cooldownMs?: number;
};

export type AdminRecord = {
  telegramId: number;
  addedBy: number;
  addedAt: number;
};

export type DepositToken = "ton" | "usdt" | "nft";
export type DepositStatus =
  | "pending"
  | "expired"
  | "completed"
  | "refund_requested"
  | "refunded";

export type Deposit = {
  id: string;
  minerId: string;
  /** Token units (TON / USDT). Expected amount while pending, amount received once completed. */
  amount: number;
  /** On-chain event id, empty until the payment is found. */
  txHash: string;
  /** Wallet the payment is made from (used as the refund destination). */
  wallet?: string;
  createdAt: number;
  /** Older manually-reported deposits have no token/status. */
  token?: DepositToken;
  status?: DepositStatus;
  /** Unique memo the payment must carry, e.g. "MTP-DAB12CD34". */
  comment?: string;
  /** "verify" = the one-time account verification fee (not a pool deposit, never credited, never refundable). */
  purpose?: "verify";
  expiresAt?: number;
  /** MTP credited per 1 token, locked in when the deposit is created. */
  rate?: number;
  /** MTP added to the pool when completed. */
  mtp?: number;
  /** MTP taken back from the pool while a refund is requested. */
  deducted?: number;
  submittedAt?: number;
  /** NFT holds only: the NFT that was sent to the admin wallet. */
  nftAddress?: string;
  nftName?: string;
  nftImage?: string;
  paidAt?: number;
  refundRequestedAt?: number;
  refundRejectedAt?: number;
  refundedAt?: number;
  refundTx?: string;
  resolvedBy?: number;
};

/** An NFT in the user's wallet, with the pool credit the admin set for it. */
export type NftItemView = {
  address: string; // raw "0:<hex>"
  name: string;
  image?: string;
  collection?: string; // raw address
  value: number; // MTP added to the pool when held (0 = not holdable yet)
  pinned: boolean; // from a collection in PINNED_NFT_COLLECTIONS: always shown at the top
};

export type HistoryKind = "referral_bonus" | "squad_commission" | "admin_credit";

export type HistoryEntry = {
  id: string;
  minerId: string;
  kind: HistoryKind;
  amount: number;
  note?: string;
  createdAt: number;
};

export type DepositInfo = {
  enabled: boolean;
  address: string;
  tonRate: number;
  usdtRate: number; // 0 = USDT deposits closed
  minTon: number;
  minUsdt: number;
  maxTon: number; // 0 = no limit
  maxUsdt: number; // 0 = no limit
};

export type PreparedDeposit = {
  id: string;
  validUntil: number;
  messages: { address: string; amount: string; payload: string }[];
};

export type JoinChannel = { url: string; chatId: string; title?: string };
/** What the app shows for each required channel. */
export type JoinChannelView = { url: string; title: string; joined: boolean };

export type AppSettings = {
  _id: "settings";
  welcomeText: string;
  welcomeImage?: string;
  welcomeButton: string;
  /** Maintenance page: when on, everyone who opens the app sees it (/maintainpopupon, /maintainpopupoff). */
  maintenanceOn?: boolean;
  maintenanceText?: string;
  /** Tasks section hidden from the app for everyone (/hidetasks, /showtasks). */
  tasksHidden?: boolean;
  /** One-time account verification fee in TON, set with /setverifyfee (default VERIFY_FEE_TON). */
  verifyFeeTon?: number;
  /** Account verification required before withdrawing. Default on. /verifyon, /verifyoff. */
  verifyEnabled?: boolean;
  /** The Contact Admin button / box is hidden in the app (/hidecontact, /showcontact). */
  contactHidden?: boolean;
  /** KINGY reward per referral set with /setreferral. Missing or -1 = built-in REFERRAL_BONUS. */
  referralBonus?: number;
  /** KINGY price in USD set by the owner with /setkingyprice. Missing = use the live price. */
  priceUsd?: number;
  /** Channel-join popup (/channeljoinpopupshow, /noneedchanneljoin). */
  /** Channels the user must join (one or many). Managed with /channeljoinpopupshow, /channeljoinremove. */
  joinChannels?: JoinChannel[];
  joinEnabled?: boolean;
  joinUrl?: string;
  /** What the bot checks membership against: "@username" or a "-100…" chat id. */
  joinChatId?: string;
  /** Withdraw notice: when on, users see this message and cannot withdraw (/withdrawmsg…). */
  withdrawBlockEnabled?: boolean;
  withdrawBlockText?: string;
  /** Telegram IDs that are NOT blocked while the withdraw notice is on (/withdrawallow). */
  withdrawAllowIds?: number[];
  /** Do admins (not only the owner) get deposit messages? Default yes (/admindepositmsgon|off). */
  depositMsgToAdmins?: boolean;
  latestPostUrl?: string;
  latestPostAt?: number;
  tasksRefreshedAt?: number;
  /** Withdraw rules, editable by the owner from the bot. */
  minWithdraw?: number;
  maxWithdraw?: number; // 0 / undefined = no limit
  withdrawFee?: number;
  /** Deposits: receiving wallet + MTP credited per 1 token (owner sets via bot). */
  depositAddress?: string;
  tonRate?: number;
  usdtRate?: number;
  /** Per-token deposit limits, editable by the owner from the bot (0/undefined max = no limit). */
  minDepositTon?: number;
  maxDepositTon?: number;
  minDepositUsdt?: number;
  maxDepositUsdt?: number;
  /** NFT hold values in MTP, keyed by raw NFT or collection address. */
  nftValues?: Record<string, number>;
  nftDefaultValue?: number;
  /** Ads switched off (/adsoff). Missing = on. */
  adsOff?: boolean;
  /** Which network runs (/adsmode): adsgram, monetag or both. Missing = both. */
  adsMode?: AdsMode;
  /** KINGY per rewarded ad (/setadreward). Missing = AD_REWARD_DEFAULT. */
  adReward?: number;
  /** Rewarded ads per user per day (/setadlimit). Missing = AD_DAILY_LIMIT_DEFAULT. */
  adDailyLimit?: number;
  /** Minutes between Wallet ads (/setwalletad). -1 = Wallet ad off. Missing = default. */
  walletAdCooldownMin?: number;
  /** Seconds after the app opens before one automatic ad (/setopenad). 0 = off. Missing = default. */
  openAdSec?: number;
  /** AdsGram block ids (/setadsblock). */
  adsgramRewardBlock?: string;
  adsgramWalletBlock?: string;
  /** Monetag Telegram Mini App zone id (/setmonetag). */
  monetagZone?: string;
  /** Set when AdsGram first called our Reward URL: from then on only that callback pays AdsGram ads. */
  adsgramCallbackAt?: number;
};

export type AdsMode = "adsgram" | "monetag" | "both";

export type SquadMember = {
  id: string;
  name: string;
  level: number;
  mining: boolean;
  /** Referral reward for this member is qualified but not yet claimed by the parent. */
  pendingClaim: boolean;
  /** True once this member has started mining at least once (permanent, unlike "mining"). */
  qualified: boolean;
};

export type Miner = {
  id: string;
  telegramId?: number;
  name: string;
  username?: string;
  wallet?: string;
  walletProvider?: string;
  pool: number;
  holding: number;
  unclaimed: number;
  lastAccruedAt: number;
  mining: boolean;
  level: number;
  refCode: string;
  referredBy?: string;
  referralPaid: boolean;
  referralPending?: boolean;
  referralNotified?: boolean;
  /** 10% squad commission credited from this miner's referrals, not yet moved to pool. */
  commissionUnclaimed?: number;
  /** Squad commission is counted from this moment; moves forward each time it is claimed. */
  squadSince?: number;
  /** When this miner pressed Start mining (their parent earns commission from then on). */
  miningStartedAt?: number;
  squadCount: number;
  squadEarned: number;
  /** Task ids ever claimed at least once (history; does not gate repeat claims). */
  completedTasks: string[];
  taskStarts?: Record<string, number>;
  /** Last claim time per task id, used with TaskDef.cooldownMs to gate repeat claims. */
  taskClaims?: Record<string, number>;
  lastDailyAt?: number;
  /** Rewarded ads: day key of adCount, ads paid that day, last paid ad, when the current ad was opened. */
  adDay?: string;
  adCount?: number;
  lastAdAt?: number;
  adStartAt?: number;
  dailyStreak?: number;
  dailyBest?: number;
  /** True once the 0.5 TON account verification payment has been confirmed on-chain. */
  accountVerified?: boolean;
  verifiedAt?: number;
  /** TonAPI event id of the verification payment. */
  verifyTx?: string;
  earningsByDay?: Record<string, number>;
  createdAt: number;
  claimedTotal: number;
  withdrawnTotal: number;
  /** Highest level ever reached (holding can drop via NFT/deposit refunds, this never does). */
  peakLevel?: number;
};

export type LeaderRow = {
  id: string;
  name: string;
  level: number;
  ths: number;
  claimedTotal: number;
};

export type EarningsPoint = { day: string; amount: number };

export type MinerView = {
  miner: Miner;
  unclaimed: number;
  ths: number;
  ratePerSecond: number;
  nextLevel: { level: number; name: string; hold: number; ths: number } | null;
  usdPrice: number;
  minWithdraw: number;
  maxWithdraw: number; // 0 = no limit
  withdrawFee: number;
  deposit: DepositInfo;
  nftHolds: number;
  /** Squad commission credited but not yet moved to the withdrawable pool. */
  commissionUnclaimed: number;
  /** Combined MTP/second the squad is projected to earn the parent in commission right now. */
  squadRatePerSecond: number;
  /** Server time the commission number was calculated at; the live counter continues from here. */
  commissionAsOf: number;
  /** Highest level ever reached (holding can drop via NFT/deposit refunds, this never does). */
  peakLevel: number;
  /** MTP balance needed to reach the current level (for a "% to next level" progress bar). */
  currentLevelHold: number;
  /** Net MTP earned today (same value as the last point in earningsSeries). */
  todayEarnings: number;
  /** Paid the account verification fee OR currently holding an NFT (shown as the Verified badge). */
  verifiedBadge: boolean;
  /** True while withdrawals are blocked because the account is not verified. */
  verifyRequired: boolean;
  /** Account verification fee, in TON. */
  verifyFeeTon: number;
  /** False until the owner has set the deposit wallet (the verification fee is paid to it). */
  verifyOpen: boolean;
  /** A verification payment that was started but not confirmed yet (so the user can tap "Check payment"). */
  verifyPendingId: string | null;
  referralHistory: HistoryEntry[];
  networkMiners: number;
  networkThs: number;
  squad: SquadMember[];
  withdrawals: Withdrawal[];
  deposits: Deposit[];
  leaderboard: LeaderRow[];
  tasks: TaskDef[];
  /** True while an admin has hidden the Tasks section. The app removes the tab. */
  tasksHidden: boolean;
  /** False while the owner has turned account verification OFF (/verifyoff). */
  verifyEnabled: boolean;
  /** True while an admin has hidden the Contact Admin button and box. */
  contactHidden: boolean;
  /** KINGY a member earns per referral right now (admin sets it with /setreferral). */
  referralBonus: number;
  invitePath: string;
  inviteLink: string;
  channelMember: boolean;
  channelUrl: string;
  /** Every required channel, with whether this user has joined it. Empty = no popup. */
  channels: JoinChannelView[];
  /** Message shown when the user taps Pay out. Empty = withdrawals are open. */
  withdrawNotice: string;
  /** Set while the owner/admin has turned the maintenance page on. */
  maintenance: { text: string } | null;
  dailyReady: boolean;
  earningsSeries: EarningsPoint[];
  /** Ads settings for the app. */
  ads: AdsView;
};

export type AdsView = {
  enabled: boolean;
  /** Which network runs: adsgram, monetag or both (both = take turns, the other one is the backup). */
  mode: AdsMode;
  /** KINGY per rewarded ad. */
  reward: number;
  dailyLimit: number;
  /** Rewarded ads already paid today. */
  todayCount: number;
  /** Empty when AdsGram is not used. */
  rewardBlock: string;
  walletBlock: string;
  /** Minutes between Wallet ads; -1 = no Wallet ad. */
  walletCooldownMin: number;
  /** Seconds after the app opens before one automatic ad; 0 = off. */
  openAdSec: number;
  /** Empty when Monetag is not used. */
  monetagZone: string;
};

export type BootResult =
  | { access: "telegram_required" }
  | { access: "ok"; view: MinerView };
