import { MongoClient, type Collection, type Db } from "mongodb";
import { DEFAULT_WELCOME, DEFAULT_WELCOME_BUTTON, LEVELS, VERIFY_FEE_TON } from "./config";
import type {
  AdminRecord,
  AppSettings,
  Deposit,
  DepositStatus,
  HistoryEntry,
  HistoryKind,
  Miner,
  TaskDef,
  Withdrawal,
} from "./types";

type Memory = {
  miners: Map<string, Miner>;
  withdrawals: Map<string, Withdrawal>;
  tasks: Map<string, TaskDef>;
  admins: Map<number, AdminRecord>;
  deposits: Map<string, Deposit>;
  history: Map<string, HistoryEntry>;
  settings: AppSettings;
};

const g = globalThis as typeof globalThis & {
  __mtpMemory?: Memory;
  __mtpMongo?: { client: MongoClient; db: Db };
};

// Mongo adds `_id: ObjectId` to every document. ObjectId cannot be serialized by
// TanStack Start server functions (Seroval error), so never read it back.
const NO_ID = { projection: { _id: 0 } } as const;

function memory(): Memory {
  if (!g.__mtpMemory) {
    g.__mtpMemory = {
      miners: new Map(),
      withdrawals: new Map(),
      tasks: new Map(),
      admins: new Map(),
      deposits: new Map(),
      history: new Map(),
      settings: {
        _id: "settings",
        welcomeText: DEFAULT_WELCOME,
        welcomeButton: DEFAULT_WELCOME_BUTTON,
      },
    };
  }
  return g.__mtpMemory;
}

/** Indexes keep every lookup fast as users grow. Safe to run on every start. */
async function ensureIndexes(db: Db): Promise<void> {
  const make = async (name: string, spec: Record<string, 1 | -1>) => {
    try {
      await db.collection(name).createIndex(spec, { background: true });
    } catch (err) {
      console.error(`[mtp] index ${name} ${JSON.stringify(spec)} failed:`, err instanceof Error ? err.message : err);
    }
  };
  await Promise.all([
    make("miners", { id: 1 }),
    make("miners", { telegramId: 1 }),
    make("miners", { refCode: 1 }),
    make("miners", { referredBy: 1 }),
    make("miners", { claimedTotal: -1 }),
    make("miners", { mining: 1 }),
    make("withdrawals", { id: 1 }),
    make("withdrawals", { minerId: 1, createdAt: -1 }),
    make("withdrawals", { status: 1 }),
    make("deposits", { id: 1 }),
    make("deposits", { minerId: 1, createdAt: -1 }),
    make("deposits", { status: 1 }),
    make("history", { minerId: 1, createdAt: -1 }),
    make("admins", { telegramId: 1 }),
    make("tasks", { id: 1 }),
  ]);
}

async function mongo(): Promise<{
  miners: Collection<Miner>;
  withdrawals: Collection<Withdrawal>;
  tasks: Collection<TaskDef>;
  admins: Collection<AdminRecord>;
  deposits: Collection<Deposit>;
  history: Collection<HistoryEntry>;
  settings: Collection<AppSettings>;
} | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (!g.__mtpMongo) {
    // The database can be far from the server (each round trip is slow), and opening a new connection
    // costs seconds. Keep plenty of warm connections so requests never queue behind each other.
    const client = new MongoClient(uri, {
      maxPoolSize: 60,
      minPoolSize: 12,
      maxIdleTimeMS: 600_000,
      connectTimeoutMS: 15_000,
      serverSelectionTimeoutMS: 15_000,
    });
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || "mtp_miner");
    g.__mtpMongo = { client, db };
    void ensureIndexes(db);
  }
  const { db } = g.__mtpMongo;
  return {
    miners: db.collection<Miner>("miners"),
    withdrawals: db.collection<Withdrawal>("withdrawals"),
    tasks: db.collection<TaskDef>("tasks"),
    admins: db.collection<AdminRecord>("admins"),
    deposits: db.collection<Deposit>("deposits"),
    history: db.collection<HistoryEntry>("history"),
    settings: db.collection<AppSettings>("settings"),
  };
}

export async function getMiner(id: string): Promise<Miner | null> {
  const db = await mongo();
  if (db) return (await db.miners.findOne({ id }, NO_ID)) ?? null;
  return memory().miners.get(id) ?? null;
}

export async function getMinerByTelegram(telegramId: number): Promise<Miner | null> {
  const db = await mongo();
  if (db) return (await db.miners.findOne({ telegramId }, NO_ID)) ?? null;
  for (const miner of memory().miners.values()) {
    if (miner.telegramId === telegramId) return miner;
  }
  return null;
}

export async function getMinerByRef(refCode: string): Promise<Miner | null> {
  const code = refCode.trim().toUpperCase();
  const db = await mongo();
  if (db) return (await db.miners.findOne({ refCode: code }, NO_ID)) ?? null;
  for (const miner of memory().miners.values()) {
    if (miner.refCode === code) return miner;
  }
  return null;
}

export async function saveMiner(miner: Miner): Promise<void> {
  const db = await mongo();
  if (db) {
    // The verification fields are only ever written by the payment check (setMinerFields),
    // so a stale copy of the miner can never switch the verified flag back off.
    const { accountVerified: _v, verifiedAt: _t, verifyTx: _x, ...rest } = miner;
    await db.miners.updateOne({ id: miner.id }, { $set: rest }, { upsert: true });
    return;
  }
  memory().miners.set(miner.id, miner);
}

export async function listSquad(refCode: string): Promise<Miner[]> {
  const db = await mongo();
  if (db) {
    return db.miners.find({ referredBy: refCode }, NO_ID).limit(50).toArray();
  }
  return [...memory().miners.values()].filter((m) => m.referredBy === refCode);
}

export async function leaderboard(limit = 10): Promise<Miner[]> {
  const db = await mongo();
  if (db) {
    return db.miners
      .find({ claimedTotal: { $gt: 0 } }, NO_ID)
      .sort({ claimedTotal: -1, level: -1 })
      .limit(limit)
      .toArray();
  }
  return [...memory().miners.values()]
    .filter((row) => row.claimedTotal > 0)
    .sort((a, b) => b.claimedTotal - a.claimedTotal || b.level - a.level)
    .slice(0, limit);
}

export async function networkStats(): Promise<{ miners: number; ths: number }> {
  const db = await mongo();
  if (db) {
    const miners = await db.miners.countDocuments();
    // Inclusion-only projection. Never pass `_id: 0` — the Node driver rejects mixed exclusion.
    const rows = await db.miners.find({ mining: true }, { projection: { level: 1 } }).toArray();
    const ths = rows.reduce((sum, row) => sum + (LEVELS[row.level]?.ths ?? 0), 0);
    return { miners, ths };
  }
  const all = [...memory().miners.values()];
  const ths = all.reduce(
    (sum, row) => sum + (row.mining ? (LEVELS[row.level]?.ths ?? 0) : 0),
    0,
  );
  return { miners: all.length, ths };
}

export async function userCounts(): Promise<{ total: number; today: number; week: number }> {
  const now = Date.now();
  const day = 86_400_000;
  const db = await mongo();
  if (db) {
    const [total, today, week] = await Promise.all([
      db.miners.countDocuments({ telegramId: { $exists: true } }),
      db.miners.countDocuments({ telegramId: { $exists: true }, createdAt: { $gte: now - day } }),
      db.miners.countDocuments({ telegramId: { $exists: true }, createdAt: { $gte: now - 7 * day } }),
    ]);
    return { total, today, week };
  }
  const rows = [...memory().miners.values()].filter((m) => m.telegramId);
  return {
    total: rows.length,
    today: rows.filter((m) => now - m.createdAt < day).length,
    week: rows.filter((m) => now - m.createdAt < 7 * day).length,
  };
}

export async function listTelegramMiners(): Promise<Miner[]> {
  const db = await mongo();
  if (db) {
    return db.miners.find({ telegramId: { $gt: 0 } }, NO_ID).toArray();
  }
  return [...memory().miners.values()].filter((m) => m.telegramId);
}

export async function addWithdrawal(row: Withdrawal): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.withdrawals.insertOne({ ...row });
    return;
  }
  memory().withdrawals.set(row.id, row);
}

export async function getWithdrawal(id: string): Promise<Withdrawal | null> {
  const db = await mongo();
  if (db) return (await db.withdrawals.findOne({ id }, NO_ID)) ?? null;
  return memory().withdrawals.get(id) ?? null;
}

export async function saveWithdrawal(row: Withdrawal): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.withdrawals.updateOne({ id: row.id }, { $set: row }, { upsert: true });
    return;
  }
  memory().withdrawals.set(row.id, row);
}

export async function listWithdrawals(minerId: string): Promise<Withdrawal[]> {
  const db = await mongo();
  if (db) {
    return db.withdrawals.find({ minerId }, NO_ID).sort({ createdAt: -1 }).limit(20).toArray();
  }
  return [...memory().withdrawals.values()]
    .filter((row) => row.minerId === minerId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20);
}

export async function listPendingWithdrawals(): Promise<Withdrawal[]> {
  const db = await mongo();
  if (db) {
    return db.withdrawals.find({ status: "pending" }, NO_ID).sort({ createdAt: -1 }).limit(50).toArray();
  }
  return [...memory().withdrawals.values()]
    .filter((row) => row.status === "pending")
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50);
}

/** A big batch of pending withdrawals, used by the fast bulk reject. */
export async function listPendingWithdrawalsBatch(limit: number): Promise<Withdrawal[]> {
  const db = await mongo();
  if (db) {
    return db.withdrawals.find({ status: "pending" }, NO_ID).sort({ createdAt: 1 }).limit(limit).toArray();
  }
  return [...memory().withdrawals.values()]
    .filter((row) => row.status === "pending")
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, limit);
}

export async function countByStatus(
  status: Withdrawal["status"],
): Promise<number> {
  const db = await mongo();
  if (db) return db.withdrawals.countDocuments({ status });
  return [...memory().withdrawals.values()].filter((row) => row.status === status).length;
}

let tasksCache: { rows: TaskDef[]; at: number } | null = null;
let adminsCache: { rows: AdminRecord[]; at: number } | null = null;
const LIST_TTL_MS = 15_000;

export async function saveTask(task: TaskDef): Promise<void> {
  tasksCache = null;
  const db = await mongo();
  if (db) {
    await db.tasks.updateOne({ id: task.id }, { $set: task }, { upsert: true });
    return;
  }
  memory().tasks.set(task.id, task);
}

export async function getTask(id: string): Promise<TaskDef | null> {
  const key = id.trim();
  const db = await mongo();
  if (db) return (await db.tasks.findOne({ id: key }, NO_ID)) ?? null;
  return memory().tasks.get(key) ?? null;
}

export async function deleteTask(id: string): Promise<boolean> {
  tasksCache = null;
  const db = await mongo();
  if (db) {
    const res = await db.tasks.deleteOne({ id });
    return res.deletedCount > 0;
  }
  return memory().tasks.delete(id);
}

export async function listTasks(): Promise<TaskDef[]> {
  // Read by every app open; the list only changes when an admin edits tasks, so keep it for a few seconds.
  if (tasksCache && Date.now() - tasksCache.at < LIST_TTL_MS) return tasksCache.rows;
  const db = await mongo();
  const rows = db
    ? await db.tasks.find({}, NO_ID).sort({ category: 1, createdAt: 1 }).toArray()
    : [...memory().tasks.values()].sort((a, b) => a.createdAt - b.createdAt);
  tasksCache = { rows, at: Date.now() };
  return rows;
}

export async function updateReactLatestLinks(link: string): Promise<number> {
  tasksCache = null;
  const now = Date.now();
  const db = await mongo();
  if (db) {
    const res = await db.tasks.updateMany(
      { verification: "react_latest" },
      { $set: { link, updatedAt: now } },
    );
    return res.modifiedCount;
  }
  let n = 0;
  for (const task of memory().tasks.values()) {
    if (task.verification === "react_latest") {
      task.link = link;
      task.updatedAt = now;
      n += 1;
    }
  }
  return n;
}

export async function getAdmin(telegramId: number): Promise<AdminRecord | null> {
  // Checked on every bot message: answered from the cached admin list (a handful of rows).
  return (await listAdmins()).find((row) => row.telegramId === telegramId) ?? null;
}

export async function addAdmin(row: AdminRecord): Promise<void> {
  adminsCache = null;
  const db = await mongo();
  if (db) {
    await db.admins.updateOne({ telegramId: row.telegramId }, { $set: row }, { upsert: true });
    return;
  }
  memory().admins.set(row.telegramId, row);
}

export async function removeAdmin(telegramId: number): Promise<boolean> {
  adminsCache = null;
  const db = await mongo();
  if (db) {
    const res = await db.admins.deleteOne({ telegramId });
    return res.deletedCount > 0;
  }
  return memory().admins.delete(telegramId);
}

export async function listAdmins(): Promise<AdminRecord[]> {
  if (adminsCache && Date.now() - adminsCache.at < LIST_TTL_MS) return adminsCache.rows;
  const db = await mongo();
  const rows = db ? await db.admins.find({}, NO_ID).toArray() : [...memory().admins.values()];
  adminsCache = { rows, at: Date.now() };
  return rows;
}

export async function addDeposit(row: Deposit): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.deposits.insertOne({ ...row });
    return;
  }
  memory().deposits.set(row.id, row);
}

export async function listDeposits(minerId: string): Promise<Deposit[]> {
  const db = await mongo();
  if (db) {
    return db.deposits.find({ minerId }, NO_ID).sort({ createdAt: -1 }).limit(20).toArray();
  }
  return [...memory().deposits.values()]
    .filter((row) => row.minerId === minerId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20);
}

export async function getDeposit(id: string): Promise<Deposit | null> {
  const db = await mongo();
  if (db) return (await db.deposits.findOne({ id }, NO_ID)) ?? null;
  return memory().deposits.get(id) ?? null;
}

export async function patchDeposit(id: string, patch: Partial<Deposit>): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.deposits.updateOne({ id }, { $set: patch });
    return;
  }
  const row = memory().deposits.get(id);
  if (row) Object.assign(row, patch);
}

/**
 * Atomically moves a deposit from one of the `from` statuses to a new state.
 * Returns the updated row, or null if it was not in an allowed status (already handled).
 * This is what stops a payment from being credited twice.
 */
export async function transitionDeposit(
  id: string,
  from: DepositStatus[],
  patch: Partial<Deposit>,
): Promise<Deposit | null> {
  const db = await mongo();
  if (db) {
    const res = await db.deposits.findOneAndUpdate(
      { id, status: { $in: from } },
      { $set: patch },
      { returnDocument: "after", projection: { _id: 0 } },
    );
    return res ?? null;
  }
  const row = memory().deposits.get(id);
  if (!row || !row.status || !from.includes(row.status)) return null;
  Object.assign(row, patch);
  return row;
}

export async function listDepositsByStatus(statuses: DepositStatus[]): Promise<Deposit[]> {
  const db = await mongo();
  if (db) {
    return db.deposits
      .find({ status: { $in: statuses } }, NO_ID)
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
  }
  return [...memory().deposits.values()]
    .filter((row) => row.status && statuses.includes(row.status))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50);
}

/** Atomic add/subtract on the pool so a deposit can never overwrite other balance changes. */
export async function incMinerPool(minerId: string, delta: number): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.miners.updateOne({ id: minerId }, { $inc: { pool: delta } });
    return;
  }
  const miner = memory().miners.get(minerId);
  if (miner) miner.pool += delta;
}

/**
 * Saves a miner without ever overwriting the balance with a stale value: every field is $set except
 * `pool`, which is changed by the exact difference this request made (an atomic $inc).
 */
export async function persistMiner(miner: Miner, poolBefore: number): Promise<void> {
  // accountVerified / verifiedAt / verifyTx are left out on purpose (see saveMiner).
  const { pool, accountVerified: _v, verifiedAt: _t, verifyTx: _x, ...rest } = miner;
  const delta = pool - poolBefore;
  const db = await mongo();
  if (db) {
    const update: Record<string, unknown> = { $set: rest };
    if (Math.abs(delta) > 1e-12) update.$inc = { pool: delta };
    await db.miners.updateOne({ id: miner.id }, update, { upsert: true });
    return;
  }
  memory().miners.set(miner.id, miner);
}

/** Atomically empties `unclaimed`, and returns the miner as it was just BEFORE (so nobody can claim twice). */
export async function takeUnclaimed(minerId: string): Promise<Miner | null> {
  const db = await mongo();
  const now = Date.now();
  if (db) {
    const prior = await db.miners.findOneAndUpdate(
      { id: minerId },
      { $set: { unclaimed: 0, lastAccruedAt: now } },
      { returnDocument: "before", projection: { _id: 0 } },
    );
    return prior ?? null;
  }
  const m = memory().miners.get(minerId);
  if (!m) return null;
  const copy = { ...m };
  m.unclaimed = 0;
  m.lastAccruedAt = now;
  return copy;
}

/** Atomically takes the squad commission waiting for this miner. Returns the amount taken. */
export async function takeCommission(minerId: string): Promise<number> {
  const db = await mongo();
  if (db) {
    const prior = await db.miners.findOneAndUpdate(
      { id: minerId, commissionUnclaimed: { $gt: 0 } },
      { $set: { commissionUnclaimed: 0 } },
      { returnDocument: "before", projection: { _id: 0, commissionUnclaimed: 1 } },
    );
    return prior?.commissionUnclaimed ?? 0;
  }
  const m = memory().miners.get(minerId);
  const amount = m?.commissionUnclaimed ?? 0;
  if (m) m.commissionUnclaimed = 0;
  return amount;
}

/** Just the fields needed to calculate the squad commission, for every child (not capped like the squad list). */
export type SquadRateRow = Pick<Miner, "mining" | "level" | "createdAt" | "miningStartedAt">;
export async function squadRateRows(refCode: string): Promise<SquadRateRow[]> {
  const db = await mongo();
  if (db) {
    return (await db.miners
      .find({ referredBy: refCode, mining: true }, { projection: { _id: 0, mining: 1, level: 1, createdAt: 1, miningStartedAt: 1 } })
      .limit(20_000)
      .toArray()) as SquadRateRow[];
  }
  return [...memory().miners.values()].filter((m) => m.referredBy === refCode && m.mining);
}

/**
 * Takes the stored squad commission and moves the "since" marker forward, in one atomic step that only
 * succeeds if nobody else claimed in between. Returns the stored amount, or null if it lost the race.
 */
export async function takeCommissionCas(
  minerId: string,
  expectedSince: number | undefined,
  now: number,
): Promise<number | null> {
  const db = await mongo();
  if (db) {
    const filter = expectedSince === undefined ? { id: minerId, squadSince: { $exists: false } } : { id: minerId, squadSince: expectedSince };
    const prior = await db.miners.findOneAndUpdate(
      filter,
      { $set: { commissionUnclaimed: 0, squadSince: now } },
      { returnDocument: "before", projection: { _id: 0, commissionUnclaimed: 1 } },
    );
    return prior ? (prior.commissionUnclaimed ?? 0) : null;
  }
  const m = memory().miners.get(minerId);
  if (!m || m.squadSince !== expectedSince) return null;
  const stored = m.commissionUnclaimed ?? 0;
  m.commissionUnclaimed = 0;
  m.squadSince = now;
  return stored;
}

/** Sets the commission start marker once (first time a parent is seen), without ever moving it. */
export async function initSquadSince(minerId: string, now: number): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.miners.updateOne({ id: minerId, squadSince: { $exists: false } }, { $set: { squadSince: now } });
    return;
  }
  const m = memory().miners.get(minerId);
  if (m && m.squadSince === undefined) m.squadSince = now;
}

/** Marks an invited miner's reward as paid. True only for the first caller. */
export async function markReferralPaid(childId: string): Promise<boolean> {
  const db = await mongo();
  if (db) {
    const res = await db.miners.updateOne(
      { id: childId, referralPaid: { $ne: true } },
      { $set: { referralPaid: true, referralPending: false } },
    );
    return res.modifiedCount === 1;
  }
  const m = memory().miners.get(childId);
  if (!m || m.referralPaid) return false;
  m.referralPaid = true;
  m.referralPending = false;
  return true;
}

/** Atomic daily-bonus gate: true only if the last claim was more than 24h ago (or never). */
export async function claimDailySlot(minerId: string, now: number): Promise<boolean> {
  const db = await mongo();
  if (db) {
    const res = await db.miners.updateOne(
      { id: minerId, $or: [{ lastDailyAt: { $exists: false } }, { lastDailyAt: { $lte: now - 86_400_000 } }, { lastDailyAt: 0 }] },
      { $set: { lastDailyAt: now } },
    );
    return res.modifiedCount === 1;
  }
  const m = memory().miners.get(minerId);
  if (!m || (m.lastDailyAt && now - m.lastDailyAt < 86_400_000)) return false;
  m.lastDailyAt = now;
  return true;
}

/** Atomic task-claim gate, per task and cooldown. True only for the first caller. */
export async function claimTaskSlot(minerId: string, taskId: string, now: number, cooldown: number): Promise<boolean> {
  const db = await mongo();
  const key = `taskClaims.${taskId}`;
  if (db) {
    const free =
      cooldown <= 0
        ? { [key]: { $exists: false } }
        : { $or: [{ [key]: { $exists: false } }, { [key]: { $lte: now - cooldown } }] };
    const res = await db.miners.updateOne({ id: minerId, ...free }, { $set: { [key]: now } });
    return res.modifiedCount === 1;
  }
  const m = memory().miners.get(minerId);
  if (!m) return false;
  const last = m.taskClaims?.[taskId];
  if (last !== undefined && (cooldown <= 0 || now - last < cooldown)) return false;
  m.taskClaims = { ...m.taskClaims, [taskId]: now };
  return true;
}

/** Atomic increments, so two events at once cannot overwrite each other. */
export async function incMinerFields(minerId: string, delta: Record<string, number>): Promise<void> {
  const inc: Record<string, number> = {};
  for (const [k, v] of Object.entries(delta)) if (v) inc[k] = v;
  if (!Object.keys(inc).length) return;
  const db = await mongo();
  if (db) {
    await db.miners.updateOne({ id: minerId }, { $inc: inc });
    return;
  }
  const m = memory().miners.get(minerId) as unknown as Record<string, number> | undefined;
  if (m) for (const [k, v] of Object.entries(inc)) m[k] = (m[k] ?? 0) + v;
}

/** Partial, atomic update. Unlike saveMiner it never overwrites fields it was not asked to change. */
export async function setMinerFields(minerId: string, fields: Partial<Miner>): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.miners.updateOne({ id: minerId }, { $set: fields });
    return;
  }
  const miner = memory().miners.get(minerId);
  if (miner) Object.assign(miner, fields);
}

/** How many accounts are verified right now. */
export async function countVerifiedMiners(): Promise<number> {
  const db = await mongo();
  if (db) return db.miners.countDocuments({ accountVerified: true });
  return [...memory().miners.values()].filter((m) => m.accountVerified).length;
}

/**
 * Makes EVERY verified account unverified again (they must pay the verification fee again).
 * Returns how many accounts were changed. Only the verification fields are touched.
 */
export async function unverifyAllMiners(): Promise<number> {
  const db = await mongo();
  if (db) {
    const res = await db.miners.updateMany(
      { accountVerified: true },
      { $set: { accountVerified: false }, $unset: { verifiedAt: "", verifyTx: "" } },
    );
    return res.modifiedCount;
  }
  let changed = 0;
  for (const miner of memory().miners.values()) {
    if (!miner.accountVerified) continue;
    miner.accountVerified = false;
    delete miner.verifiedAt;
    delete miner.verifyTx;
    changed += 1;
  }
  return changed;
}

/** Makes up to `limit` verified accounts unverified. Returns how many changed (0 = none left). */
export async function unverifyBatch(limit: number): Promise<number> {
  const db = await mongo();
  if (db) {
    const rows = await db.miners
      .find({ accountVerified: true }, { projection: { _id: 0, id: 1 } })
      .limit(limit)
      .toArray();
    if (!rows.length) return 0;
    const res = await db.miners.updateMany(
      { id: { $in: rows.map((row) => row.id) }, accountVerified: true },
      { $set: { accountVerified: false }, $unset: { verifiedAt: "", verifyTx: "" } },
    );
    return res.modifiedCount;
  }
  let changed = 0;
  for (const miner of memory().miners.values()) {
    if (changed >= limit) break;
    if (!miner.accountVerified) continue;
    miner.accountVerified = false;
    delete miner.verifiedAt;
    delete miner.verifyTx;
    changed += 1;
  }
  return changed;
}

/** Telegram ids of every user who started the bot (light: no full miner documents). */
export async function listTelegramIds(): Promise<number[]> {
  const db = await mongo();
  if (db) {
    const rows = await db.miners
      .find({ telegramId: { $gt: 0 } }, { projection: { _id: 0, telegramId: 1 } })
      .toArray();
    const ids: number[] = rows.map((row) => Number((row as { telegramId?: number }).telegramId));
    return [...new Set(ids)];
  }
  return [...new Set([...memory().miners.values()].map((m) => m.telegramId).filter((x): x is number => Boolean(x)))];
}

/** Makes ONE account unverified again. False if the account is not verified (or does not exist). */
export async function unverifyMiner(minerId: string): Promise<boolean> {
  const db = await mongo();
  if (db) {
    const res = await db.miners.updateOne(
      { id: minerId, accountVerified: true },
      { $set: { accountVerified: false }, $unset: { verifiedAt: "", verifyTx: "" } },
    );
    return res.modifiedCount === 1;
  }
  const miner = memory().miners.get(minerId);
  if (!miner || !miner.accountVerified) return false;
  miner.accountVerified = false;
  delete miner.verifiedAt;
  delete miner.verifyTx;
  return true;
}

/** Takes `amount` from the balance only if it is all there. False if the balance is too low. */
export async function spendMinerPool(minerId: string, amount: number): Promise<boolean> {
  const db = await mongo();
  if (db) {
    const res = await db.miners.updateOne({ id: minerId, pool: { $gte: amount } }, { $inc: { pool: -amount } });
    return res.modifiedCount === 1;
  }
  const miner = memory().miners.get(minerId);
  if (!miner || miner.pool < amount) return false;
  miner.pool -= amount;
  return true;
}

/** Same idea for withdrawals: only the first approve/reject of a pending request wins. */
export async function settleWithdrawal(
  id: string,
  patch: Partial<Withdrawal> & { status: "approved" | "rejected" },
): Promise<Withdrawal | null> {
  const db = await mongo();
  if (db) {
    const res = await db.withdrawals.findOneAndUpdate(
      { id, status: "pending" },
      { $set: patch },
      { returnDocument: "after", projection: { _id: 0 } },
    );
    return res ?? null;
  }
  const row = memory().withdrawals.get(id);
  if (!row || row.status !== "pending") return null;
  Object.assign(row, patch);
  return row;
}

let settingsCache: { value: AppSettings; at: number } | null = null;

export async function getSettings(): Promise<AppSettings> {
  // Settings are read many times per request; keep them in memory for 5 seconds.
  if (settingsCache && Date.now() - settingsCache.at < 5000) return settingsCache.value;
  const value = await readSettings();
  settingsCache = { value, at: Date.now() };
  return value;
}

async function readSettings(): Promise<AppSettings> {
  const fallback: AppSettings = {
    _id: "settings",
    welcomeText: DEFAULT_WELCOME,
    welcomeButton: DEFAULT_WELCOME_BUTTON,
  };
  const db = await mongo();
  if (db) {
    return (await db.settings.findOne({ _id: "settings" })) ?? fallback;
  }
  return memory().settings;
}

/** The verification fee in TON. The owner changes it with /setverifyfee. */
export async function getVerifyFee(): Promise<number> {
  const fee = (await getSettings()).verifyFeeTon;
  return typeof fee === "number" && fee > 0 ? fee : VERIFY_FEE_TON;
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const next: AppSettings = { ...current, ...patch, _id: "settings" };
  const db = await mongo();
  if (db) {
    await db.settings.updateOne({ _id: "settings" }, { $set: next }, { upsert: true });
    settingsCache = { value: next, at: Date.now() };
    return next;
  }
  memory().settings = next;
  settingsCache = { value: next, at: Date.now() };
  return next;
}

export async function countTasks(): Promise<number> {
  const db = await mongo();
  if (db) return db.tasks.countDocuments();
  return memory().tasks.size;
}

export async function countMining(): Promise<number> {
  const db = await mongo();
  if (db) return db.miners.countDocuments({ mining: true });
  return [...memory().miners.values()].filter((m) => m.mining).length;
  }

export async function addHistory(entry: HistoryEntry): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.history.insertOne({ ...entry });
    return;
  }
  memory().history.set(entry.id, entry);
}

export async function listHistory(
  minerId: string,
  kinds: HistoryKind[],
  limit = 30,
): Promise<HistoryEntry[]> {
  const db = await mongo();
  if (db) {
    return db.history
      .find({ minerId, kind: { $in: kinds } }, NO_ID)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
  }
  return [...memory().history.values()]
    .filter((row) => row.minerId === minerId && kinds.includes(row.kind))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}

/** Number of NFTs this miner currently holds (sent to the admin wallet, no refund requested). */
export async function countActiveNftHolds(minerId: string): Promise<number> {
  const db = await mongo();
  if (db) {
    return db.deposits.countDocuments({ minerId, token: "nft", status: "completed" });
  }
  return [...memory().deposits.values()].filter(
    (row) =>
      row.minerId === minerId &&
      row.token === "nft" &&
      row.status === "completed",
  ).length;
}

export async function countWithdrawals(
  minerId: string,
  statuses: Withdrawal["status"][],
): Promise<number> {
  const db = await mongo();
  if (db) return db.withdrawals.countDocuments({ minerId, status: { $in: statuses } });
  return [...memory().withdrawals.values()].filter(
    (row) => row.minerId === minerId && statuses.includes(row.status),
  ).length;
}

// Open the database connections as soon as the server starts, so the first users do not wait for them.
if (process.env.MONGODB_URI) void mongo().catch(() => undefined);

// ---- Rewarded ads ----

/** Remembers when this user opened a rewarded ad (the app may claim it only some seconds later). */
export async function markAdStart(minerId: string, now: number): Promise<void> {
  const db = await mongo();
  if (db) {
    await db.miners.updateOne({ id: minerId }, { $set: { adStartAt: now } });
    return;
  }
  const m = memory().miners.get(minerId);
  if (m) m.adStartAt = now;
}

/** Atomically takes the opened-ad marker. Returns when it was opened (0 = there was none). */
export async function takeAdStart(minerId: string): Promise<number> {
  const db = await mongo();
  if (db) {
    const prior = await db.miners.findOneAndUpdate(
      { id: minerId, adStartAt: { $gt: 0 } },
      { $set: { adStartAt: 0 } },
      { returnDocument: "before", projection: { _id: 0, adStartAt: 1 } },
    );
    return prior?.adStartAt ?? 0;
  }
  const m = memory().miners.get(minerId);
  const at = m?.adStartAt ?? 0;
  if (m) m.adStartAt = 0;
  return at;
}

/**
 * Atomic gate for one paid ad: true only while the user is under today's limit and the last paid ad
 * was at least `gapMs` ago. Two requests at the same moment can never both pass.
 */
export async function claimAdSlot(
  minerId: string,
  day: string,
  limit: number,
  now: number,
  gapMs: number,
): Promise<boolean> {
  const db = await mongo();
  const gap = { $or: [{ lastAdAt: { $exists: false } }, { lastAdAt: { $lte: now - gapMs } }] };
  if (db) {
    // Same day: count up while under the limit.
    const same = await db.miners.updateOne(
      { id: minerId, adDay: day, adCount: { $lt: limit }, ...gap },
      { $inc: { adCount: 1 }, $set: { lastAdAt: now } },
    );
    if (same.modifiedCount === 1) return true;
    if (limit < 1) return false;
    // First ad of a new day: start the count again at 1.
    const fresh = await db.miners.updateOne(
      { id: minerId, adDay: { $ne: day }, ...gap },
      { $set: { adDay: day, adCount: 1, lastAdAt: now } },
    );
    return fresh.modifiedCount === 1;
  }
  const m = memory().miners.get(minerId);
  if (!m) return false;
  if (m.lastAdAt && now - m.lastAdAt < gapMs) return false;
  const count = m.adDay === day ? (m.adCount ?? 0) : 0;
  if (count >= limit) return false;
  m.adDay = day;
  m.adCount = count + 1;
  m.lastAdAt = now;
  return true;
}
