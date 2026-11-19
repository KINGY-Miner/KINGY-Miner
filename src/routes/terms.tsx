import { createFileRoute, Link } from "@tanstack/react-router";
import { VERIFY_FEE_TON } from "@/lib/mtp/config";

export const Route = createFileRoute("/terms")({
  component: TermsPage,
});

function TermsPage() {
  return (
    <main className="mx-auto max-w-xl px-5 py-10 text-fg">
      <p className="text-xs uppercase tracking-[0.14em] text-subtle">MTP Miner</p>
      <h1 className="mt-2 font-display text-3xl font-semibold">Terms of use</h1>
      <div className="mt-6 space-y-3 text-sm leading-relaxed text-muted">
        <p>
          MTP Miner is a Telegram Mini App for mining the MTP token. Connecting a TON wallet is required
          before mining and withdrawals. Withdrawals are reviewed by an operator and are not automatic.
        </p>
        <p>
          Holding MTP in the vault changes your mining level. Vaulted tokens stay on your miner record and
          are not transferred out of your wallet by the app.
        </p>
        <p>
          Withdrawals require a verified account. Account verification is a one-time payment of{" "}
          {VERIFY_FEE_TON} TON sent from your connected wallet. The verification fee is not refundable and
          is not an identity check.
        </p>
      </div>
      <Link to="/" className="mt-8 inline-block text-sm text-mint">
        Back
      </Link>
    </main>
  );
}
