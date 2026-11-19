import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ADMIN_CONTACT_URL, TOKEN_ADDRESS, TOKEN_NAME, TOKEN_SYMBOL } from "@/lib/mtp/config";
import type { MinerView } from "@/lib/mtp/types";
import { formatMtp, formatUsd, shortAddress } from "@/lib/utils";
import { ArrowDownToLine, ArrowUpFromLine, Copy, ExternalLink, Gem } from "lucide-react";
import { toast } from "sonner";
import { LOGO_SRC } from "./brand-logo";
import { CopyText } from "./copy-text";
import { DepositBox } from "./deposit-box";
import { NftBox } from "./nft-box";
import { TonWalletButton } from "./ton-wallet-button";
import { VerifyBox } from "./verify-box";
import { openExternal } from "./telegram";

export function WalletView({
  view,
  busy,
  onConnected,
  onDisconnected,
  onWithdraw,
  onBlocked,
  onView,
}: {
  view: MinerView;
  busy: boolean;
  onConnected: (address: string, provider: string) => void;
  onDisconnected: () => void;
  onWithdraw: (amount: number) => void;
  /** Called when Request withdrawal is tapped while the withdraw notice is ON. */
  onBlocked: () => void;
  onView: (view: MinerView) => void;
}) {
  const { miner } = view;
  const [amount, setAmount] = useState(String(view.minWithdraw));
  const parsed = Number(amount);
  return (
    <section className="flex flex-col gap-5 px-4 pb-6 pt-3">
      <header>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Wallet</h1>
        <p className="mt-1 text-sm text-muted">Your {TOKEN_SYMBOL} balance and TON wallet.</p>
      </header>

      <div className="card-pro p-4">
        <div className="flex items-center gap-3">
          <img src={LOGO_SRC} alt="" width={48} height={48} className="size-12 shrink-0 object-contain" />
          <div className="min-w-0">
            <p className="font-display text-lg font-bold leading-tight">{TOKEN_NAME}</p>
            <p className="text-[11px] uppercase tracking-[0.16em] text-subtle">Token on TON</p>
          </div>
        </div>
        <p className="mt-3 text-[11px] font-medium uppercase tracking-[0.14em] text-subtle">
          Token address (TON wallet)
        </p>
        <p className="mt-1 break-all rounded-lg bg-bg/60 px-3 py-2 font-mono text-[12px] leading-snug text-fg shadow-border">
          {TOKEN_ADDRESS}
        </p>
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              navigator.clipboard
                .writeText(TOKEN_ADDRESS)
                .then(() => toast.success("Token address copied"))
                .catch(() => toast.error("Could not copy"));
            }}
          >
            <Copy className="size-4" />
            Copy
          </Button>
          <Button variant="secondary" onClick={() => openExternal(`https://tonviewer.com/${TOKEN_ADDRESS}`)}>
            <ExternalLink className="size-4" />
            Tonviewer
          </Button>
        </div>
      </div>

      <TonWalletButton
        address={miner.wallet}
        provider={miner.walletProvider}
        busy={busy}
        onConnected={onConnected}
        onDisconnected={onDisconnected}
      />

      <div className="grid grid-cols-2 gap-2">
        <Button
          variant="secondary"
          onClick={() => document.getElementById("deposit-box")?.scrollIntoView({ behavior: "smooth" })}
        >
          <ArrowDownToLine className="size-4" />
          Deposit
        </Button>
        <Button
          variant="secondary"
          onClick={() => document.getElementById("withdraw-box")?.scrollIntoView({ behavior: "smooth" })}
        >
          <ArrowUpFromLine className="size-4" />
          Withdraw
        </Button>
      </div>

      <div id="nft-box" className="rounded-[20px] p-0.5 shadow-[0_0_0_1px_var(--color-mint)]">
        <div className="flex items-center gap-1.5 px-3.5 pb-2 pt-3.5">
          <Gem className="size-3.5 text-mint" />
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-mint">NFT Hold</p>
        </div>
        <NftBox view={view} busy={busy} onView={onView} />
      </div>

      <div className="rounded-2xl bg-surface px-4 py-3 shadow-border">
        <p className="text-[11px] uppercase tracking-[0.14em] text-subtle">Pool balance</p>
        <p className="mt-1 font-display text-2xl font-semibold tabular-nums">{formatMtp(miner.pool, 2)}</p>
        <p className="text-[11px] text-muted">Withdrawable · sets your mining level</p>
        {view.nftHolds > 0 ? (
          <p className="mt-1 text-[11px] font-medium text-mint">NFT Holder · {view.nftHolds}</p>
        ) : null}
      </div>

      <div id="withdraw-box" className="rounded-2xl bg-surface p-4 shadow-border">
        <p className="text-sm font-medium">Withdraw to TON</p>
        <p className="mt-1 text-xs text-muted">
          Minimum {view.minWithdraw} {TOKEN_SYMBOL} ({formatUsd(view.minWithdraw, view.usdPrice)})
          {view.maxWithdraw > 0 ? `, maximum ${view.maxWithdraw} ${TOKEN_SYMBOL}` : ""}. Fee:{" "}
          {view.withdrawFee} {TOKEN_SYMBOL}. Payouts stay pending until an admin sends them to your
          wallet.
          {view.nftHolds > 0 ? " As an NFT Holder you have no maximum." : ""}
        </p>
        {!view.verifiedBadge ? (
          <p className="mt-1 text-xs text-muted">
            Withdrawals need a verified account. Verify once with {view.verifyFeeTon} TON. Deposits and
            NFT holds do not verify your account.
          </p>
        ) : null}
        <label className="mt-3 block text-xs text-muted" htmlFor="wd">
          Amount
        </label>
        <input
          id="wd"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="mt-1 h-11 w-full rounded-lg bg-elevated px-3 text-sm text-fg shadow-border outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        />
        {Number.isFinite(parsed) && parsed > 0 ? (
          <p className="mt-2 text-xs text-muted">
            You receive {formatMtp(Math.max(0, parsed - view.withdrawFee), 2)} {TOKEN_SYMBOL} after the{" "}
            {view.withdrawFee} {TOKEN_SYMBOL} fee.
          </p>
        ) : null}
        {view.verifyRequired ? (
          <div className="mt-3 rounded-lg bg-warn/10 p-3">
            <p className="text-xs text-warn">
              Verify your account ({view.verifyFeeTon} TON) to request a withdrawal.
            </p>
            <Button
              className="mt-2 w-full"
              variant="secondary"
              onClick={() => document.getElementById("verify-card")?.scrollIntoView({ behavior: "smooth" })}
            >
              Verify now
            </Button>
          </div>
        ) : null}
        <Button
          className="mt-3 w-full"
          disabled={busy || !miner.wallet || !Number.isFinite(parsed) || view.verifyRequired}
          onClick={() => {
            if (view.withdrawNotice) {
              onBlocked(); // scroll up to the notice and shake it; nothing is sent
              return;
            }
            onWithdraw(parsed);
          }}
        >
          Request withdrawal
        </Button>
      </div>

      <div id="deposit-box">
        <DepositBox view={view} busy={busy} onView={onView} />
      </div>

      {view.verifyEnabled ? <VerifyBox view={view} busy={busy} onView={onView} /> : null}

      <div>
        <h2 className="font-display text-lg font-semibold">History</h2>
        {view.withdrawals.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No withdrawals yet.</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {view.withdrawals.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between rounded-xl bg-surface px-3 py-3 shadow-border"
              >
                <div>
                  <p className="text-sm tabular-nums">
                    {formatMtp(row.amount, 2)} {TOKEN_SYMBOL}
                  </p>
                  <p className="text-[11px] text-muted">
                    <CopyText value={row.id} label="ID copied">{row.id}</CopyText> ·{" "}
                    <CopyText value={row.address} label="Address copied">{shortAddress(row.address)}</CopyText>
                  </p>
                  {row.fee ? (
                    <p className="text-[11px] text-muted">
                      Fee {formatMtp(row.fee, 2)} · Receive {formatMtp(row.net ?? row.amount - row.fee, 2)}
                    </p>
                  ) : null}
                  {row.txHash ? (
                    <p className="break-all font-mono text-[11px] text-muted">
                      TX <CopyText value={row.txHash} label="TX hash copied">{shortAddress(row.txHash)}</CopyText>
                    </p>
                  ) : null}
                </div>
                <span className="text-xs capitalize text-muted">
                  {row.status === "approved" ? "completed" : row.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {view.contactHidden ? null : (
        <div className="rounded-2xl bg-surface p-4 shadow-border">
          <p className="text-sm font-medium">Need help?</p>
          <p className="mt-1 text-xs text-muted">
            Questions about a deposit, withdrawal or refund? Message the admin on Telegram.
          </p>
          <Button
            className="mt-3 w-full"
            variant="secondary"
            onClick={() => openExternal(ADMIN_CONTACT_URL)}
          >
            Contact Admin
          </Button>
        </div>
      )}
    </section>
  );
}
