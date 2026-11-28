import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  checkChannel,
  claim,
  claimAd,
  startAd,
  claimDaily,
  claimPendingReferrals,
  claimSquadCommission,
  completeTask,
  connectWallet,
  disconnectWallet,
  getView,
  loadOrCreateMiner,
  viewOfMiner,
  startMining,
  startTask,
  withdraw,
} from "./engine.server";
import {
  checkDeposit,
  listNfts,
  prepareDeposit,
  prepareLevelUnlock,
  prepareNftHold,
  prepareVerifyPayment,
  requestRefund,
} from "./deposit.server";
import { getSettings } from "./store.server";
import { botTokenEnabled, newMinerId, readMinerId, writeMinerId } from "./session.server";
import { parseInitData } from "./telegram.server";
import type {
  BootResult,
  DepositStatus,
  MinerView,
  NftItemView,
  PreparedDeposit,
} from "./types";

const bootSchema = z.object({
  initData: z.string().optional(),
  startParam: z.string().optional(),
  name: z.string().optional(),
});

/** Like requireId, but refuses while the maintenance page is on (balances stay untouched). */
async function requireOpenId(): Promise<string> {
  if ((await getSettings()).maintenanceOn) {
    throw new Error("KINGY Miner is under maintenance. Please try again soon.");
  }
  return requireId();
}

async function requireId(): Promise<string> {
  const id = readMinerId();
  if (!id) throw new Error("Session missing. Reload the Mini App.");
  return id;
}

async function currentView(): Promise<MinerView> {
  const view = await getView(await requireId());
  if (!view) throw new Error("Miner not found.");
  return view;
}

function parseUser(initData: string | undefined, token?: string) {
  if (!initData) return null;
  return parseInitData(initData, token);
}

export const bootstrapMiner = createServerFn({ method: "POST" })
  .validator(bootSchema)
  .handler(async ({ data }): Promise<BootResult> => {
    const token = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
    const tg = parseUser(data.initData, token || undefined);
    if (token && !tg) return { access: "telegram_required" };
    const existing = readMinerId();
    const minerId = tg ? newMinerId(tg.id) : existing || newMinerId();
    writeMinerId(minerId);
    const name =
      tg?.first_name || data.name || (tg?.username ? `@${tg.username}` : "Miner");
    const miner = await loadOrCreateMiner({
      minerId,
      telegramId: tg?.id,
      name,
      username: tg?.username,
      startParam: data.startParam,
    });
    return { access: "ok", view: await viewOfMiner(miner) };
  });

export const getMinerState = createServerFn({ method: "GET" }).handler(
  async (): Promise<BootResult> => {
    if (botTokenEnabled() && !readMinerId()) return { access: "telegram_required" };
    try {
      return { access: "ok", view: await currentView() };
    } catch {
      if (botTokenEnabled()) return { access: "telegram_required" };
      throw new Error("Session missing. Reload the Mini App.");
    }
  },
);

export const connectWalletFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      provider: z.string().min(1).max(48),
      address: z.string().min(8).max(128),
    }),
  )
  .handler(async ({ data }): Promise<MinerView> => {
    return connectWallet(await requireOpenId(), data.provider, data.address);
  });

export const disconnectWalletFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<MinerView> => disconnectWallet(await requireOpenId()),
);

export const startMiningFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<MinerView> => startMining(await requireId()),
);

export const claimFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<MinerView> => claim(await requireId()),
);

export const startTaskFn = createServerFn({ method: "POST" })
  .validator(z.object({ taskId: z.string().min(1) }))
  .handler(async ({ data }): Promise<MinerView> => startTask(await requireId(), data.taskId));

export const completeTaskFn = createServerFn({ method: "POST" })
  .validator(z.object({ taskId: z.string().min(1) }))
  .handler(async ({ data }): Promise<MinerView> => completeTask(await requireId(), data.taskId));

export const claimDailyFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<MinerView> => claimDaily(await requireId()),
);

export const withdrawFn = createServerFn({ method: "POST" })
  .validator(z.object({ amount: z.number().positive() }))
  .handler(async ({ data }): Promise<MinerView> => withdraw(await requireId(), data.amount));

export const prepareDepositFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      token: z.enum(["ton", "usdt"]),
      amount: z.number().positive().max(1_000_000),
    }),
  )
  .handler(
    async ({ data }): Promise<PreparedDeposit> =>
      prepareDeposit(await requireOpenId(), data.token, data.amount),
  );

export const checkDepositFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(3).max(40), sent: z.boolean().optional() }))
  .handler(async ({ data }): Promise<{ status: DepositStatus; view: MinerView }> => {
    const minerId = await requireId();
    const status = await checkDeposit(minerId, data.id, data.sent ?? false);
    const view = await getView(minerId);
    if (!view) throw new Error("Miner not found.");
    return { status, view };
  });

export const listNftsFn = createServerFn({ method: "POST" })
  .validator(z.object({ refresh: z.boolean().optional() }))
  .handler(
    async ({ data }): Promise<NftItemView[]> => listNfts(await requireId(), data.refresh ?? false),
  );

export const prepareLevelUnlockFn = createServerFn({ method: "POST" })
  .validator(z.object({ level: z.number().int().min(1).max(1000) }))
  .handler(
    async ({ data }): Promise<PreparedDeposit> => prepareLevelUnlock(await requireOpenId(), data.level),
  );

/** Account verification: builds the 0.5 TON payment the wallet has to confirm. Poll it with checkDepositFn. */
export const prepareVerifyPaymentFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<PreparedDeposit> => prepareVerifyPayment(await requireOpenId()),
);

export const prepareNftHoldFn = createServerFn({ method: "POST" })
  .validator(z.object({ nft: z.string().min(10).max(128) }))
  .handler(
    async ({ data }): Promise<PreparedDeposit> => prepareNftHold(await requireOpenId(), data.nft),
  );

export const requestRefundFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(3).max(40) }))
  .handler(async ({ data }): Promise<MinerView> => {
    await requestRefund(await requireOpenId(), data.id);
    return currentView();
  });

export const claimPendingReferralsFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<MinerView> => claimPendingReferrals(await requireId()),
);

export const claimSquadCommissionFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<MinerView> => claimSquadCommission(await requireId()),
);

export const checkChannelFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<MinerView> => checkChannel(await requireId()),
);

/** The app is about to show a rewarded ad (Tasks → Watch ad). */
export const startAdFn = createServerFn({ method: "POST" }).handler(
  async (): Promise<{ ok: true }> => {
    await startAd(await requireOpenId());
    return { ok: true };
  },
);

/** The rewarded ad was watched to the end: pays the reward (or, with the AdsGram Reward URL, refreshes). */
export const claimAdFn = createServerFn({ method: "POST" })
  .validator(z.object({ source: z.enum(["adsgram", "monetag"]) }))
  .handler(async ({ data }): Promise<MinerView> => claimAd(await requireOpenId(), data.source));
