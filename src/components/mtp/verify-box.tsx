import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkDepositFn, prepareVerifyPaymentFn } from "@/lib/mtp/functions";
import type { MinerView } from "@/lib/mtp/types";
import { getTonUi } from "./ton-ui";

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

type Phase = "idle" | "preparing" | "wallet" | "verifying";

/**
 * Account verification: a one-time on-chain payment (view.verifyFeeTon TON) to the deposit wallet.
 * The wallet opens with the payment ready to confirm; the server then finds it on-chain by its memo
 * and marks the account verified. Unverified accounts cannot request withdrawals.
 */
export function VerifyBox({
  view,
  busy,
  onView,
}: {
  view: MinerView;
  busy: boolean;
  onView: (view: MinerView) => void;
}) {
  const { miner } = view;
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const working = phase !== "idle";

  async function startVerify() {
    setError("");
    setPhase("preparing");
    let prepared;
    try {
      prepared = await prepareVerifyPaymentFn();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start the verification.";
      setError(message);
      toast.error(message);
      setPhase("idle");
      return;
    }

    setPhase("wallet");
    try {
      const ui = await getTonUi();
      if (!ui.connected) {
        void ui.openModal();
        throw new Error("Reconnect your wallet, then try again.");
      }
      await ui.sendTransaction({ validUntil: prepared.validUntil, messages: prepared.messages });
    } catch (err) {
      const message =
        err instanceof Error && err.message.startsWith("Reconnect")
          ? err.message
          : "Payment was cancelled in your wallet.";
      if (alive.current) {
        setError(message);
        toast.error(message);
        setPhase("idle");
      }
      return;
    }

    if (alive.current) setPhase("verifying");
    const started = Date.now();
    let first = true;
    while (alive.current && Date.now() - started < 180_000) {
      try {
        const result = await checkDepositFn({ data: { id: prepared.id, sent: first } });
        first = false;
        onView(result.view);
        if (result.status === "completed") {
          toast.success("Account verified");
          if (alive.current) setPhase("idle");
          return;
        }
      } catch {
        /* keep polling */
      }
      await sleep(5000);
    }
    if (alive.current) {
      const message =
        "Payment not confirmed yet. If you already paid, wait a minute and tap Check payment.";
      setError(message);
      toast.error(message);
      setPhase("idle");
    }
  }

  async function checkPending() {
    if (!view.verifyPendingId) return;
    setChecking(true);
    try {
      const result = await checkDepositFn({ data: { id: view.verifyPendingId } });
      onView(result.view);
      if (result.status === "completed") toast.success("Account verified");
      else toast.error("Payment not found yet. If you just paid, wait a minute and try again.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Check failed");
    } finally {
      if (alive.current) setChecking(false);
    }
  }

  const label =
    phase === "preparing"
      ? "Preparing…"
      : phase === "wallet"
        ? "Confirm in your wallet…"
        : phase === "verifying"
          ? "Waiting for confirmation…"
          : `Verify account · ${view.verifyFeeTon} TON`;

  return (
    <div id="verify-card" className="rounded-2xl bg-surface p-4 shadow-border">
      <p className="text-sm font-medium">Account verification</p>
      <p className="mt-1 text-xs text-muted">
        Verify your account with a one-time payment of {view.verifyFeeTon} TON. Your wallet opens with the
        payment ready to confirm. You need a verified account to request withdrawals. The verification
        fee is not refundable.
      </p>

      {view.verifiedBadge ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-mint">
          <ShieldCheck className="size-4" />
          Verified
        </p>
      ) : !view.verifyOpen ? (
        <p className="mt-3 text-xs text-warn">Account verification is not open yet.</p>
      ) : (
        <>
          {error ? <p className="mt-2 text-xs text-danger">{error}</p> : null}
          {!miner.wallet ? <p className="mt-2 text-xs text-warn">Connect your wallet first.</p> : null}
          <Button
            className="mt-3 w-full"
            disabled={busy || working || !miner.wallet}
            onClick={() => void startVerify()}
          >
            {label}
          </Button>
          {view.verifyPendingId && !working ? (
            <Button
              className="mt-2 w-full"
              variant="secondary"
              disabled={checking}
              onClick={() => void checkPending()}
            >
              {checking ? "Checking…" : "Check payment"}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
