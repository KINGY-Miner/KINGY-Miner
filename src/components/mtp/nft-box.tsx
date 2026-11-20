import { Crown, Pin, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { TOKEN_SYMBOL } from "@/lib/mtp/config";
import { checkDepositFn, listNftsFn, prepareNftHoldFn } from "@/lib/mtp/functions";
import type { MinerView, NftItemView } from "@/lib/mtp/types";
import { cn, formatMtp } from "@/lib/utils";
import { getTonUi } from "./ton-ui";

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

type Phase = "idle" | "preparing" | "wallet" | "verifying";

export function NftBox({
  view,
  busy,
  onView,
}: {
  view: MinerView;
  busy: boolean;
  onView: (view: MinerView) => void;
}) {
  const wallet = view.miner.wallet;
  const [items, setItems] = useState<NftItemView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [confirm, setConfirm] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function load(force: boolean) {
    if (!wallet) return;
    setLoading(true);
    setError("");
    try {
      const list = await listNftsFn({ data: { refresh: force } });
      if (alive.current) setItems(list);
    } catch (err) {
      if (alive.current) setError(err instanceof Error ? err.message : "Could not load NFTs.");
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (wallet) void load(false);
    else setItems(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet]);

  async function hold(item: NftItemView) {
    if (confirm !== item.address) {
      setConfirm(item.address);
      return;
    }
    setConfirm(null);
    setError("");
    setCurrent(item.address);
    setPhase("preparing");
    const stop = () => {
      if (alive.current) {
        setPhase("idle");
        setCurrent(null);
      }
    };

    let prepared;
    try {
      prepared = await prepareNftHoldFn({ data: { nft: item.address } });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not start the hold.";
      setError(message);
      toast.error(message);
      stop();
      return;
    }

    if (alive.current) setPhase("wallet");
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
          : "The transfer was cancelled in your wallet.";
      if (alive.current) {
        setError(message);
        toast.error(message);
      }
      stop();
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
          void load(true);
          stop();
          return;
        }
      } catch {
        /* keep polling */
      }
      await sleep(5000);
    }
    if (alive.current) {
      const message =
        "Transfer not confirmed yet. If you already sent the NFT, check it in Your deposits above in a minute.";
      setError(message);
      toast.error(message);
    }
    stop();
  }

  const working = phase !== "idle";

  // Pinned-collection NFTs always come first (highest value first among them), then everything else,
  // highest pool credit first, so the best NFTs are always on top.
  const sorted = items
    ? [...items].sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) || b.value - a.value || a.name.localeCompare(b.name),
      )
    : null;
  const pinnedCount = sorted ? sorted.filter((i) => i.pinned).length : 0;
  const rest = sorted ? sorted.slice(pinnedCount) : null;
  const best = rest && rest.length > 0 ? rest[0] : null;
  const topValue = best ? best.value : 0;
  const hasTop = topValue > 0 && rest !== null && rest.some((i) => i.value < topValue);
  const topCount = rest ? rest.filter((i) => i.value === topValue).length : 0;

  return (
    <div className="rounded-2xl bg-surface p-4 shadow-border">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Your NFTs</p>
        <Button
          size="sm"
          variant="secondary"
          disabled={loading || !wallet || working}
          onClick={() => void load(true)}
        >
          <RefreshCw className={cn("size-4", loading && "animate-spin")} />
          Refresh
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted">
        Hold any NFT you like. The NFTs with the biggest reward are shown on top. Tap Hold, confirm in your wallet, and
        your pool updates automatically. You can request a refund at any time.
      </p>

      {!wallet ? (
        <p className="mt-3 text-sm text-warn">Connect your wallet to see your NFTs.</p>
      ) : !view.deposit.enabled ? (
        <p className="mt-3 text-sm text-warn">NFT holding is not open yet.</p>
      ) : items === null ? (
        <p className="mt-3 text-sm text-muted">{loading ? "Loading your NFTs…" : "Tap Refresh to load."}</p>
      ) : items.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No NFTs found in your wallet.</p>
      ) : (
        <>
        {pinnedCount > 0 ? (
          <div className="mt-3 flex items-start gap-2.5 rounded-xl bg-elevated p-3 shadow-border ring-1 ring-accent/40">
            <Pin className="mt-0.5 size-4 shrink-0 text-accent" />
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wide text-accent">Pinned collection</p>
              <p className="mt-0.5 text-sm text-muted">
                {pinnedCount > 1 ? `Your ${pinnedCount} NFTs from this collection are` : "This NFT is"} always
                shown first below.
              </p>
            </div>
          </div>
        ) : null}
        {best && topValue > 0 ? (
          <div className="mt-3 flex items-start gap-2.5 rounded-xl bg-elevated p-3 shadow-border ring-1 ring-warn/40">
            <Pin className="mt-0.5 size-4 shrink-0 text-warn" />
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wide text-warn">Pinned · Best reward</p>
              <p className="mt-0.5 text-lg font-semibold leading-tight">
                +{formatMtp(topValue, 2)} {TOKEN_SYMBOL}
              </p>
              <p className="mt-0.5 truncate text-xs text-muted">
                Hold {topCount > 1 ? `any of your ${topCount} top NFTs` : best.name} to get the biggest pool
                boost.
              </p>
            </div>
          </div>
        ) : null}
        <ul className="mt-3 grid grid-cols-2 gap-2">
          {(sorted ?? []).map((item) => {
            const isTop = !item.pinned && hasTop && item.value === topValue;
            const active = current === item.address;
            const label = active
              ? phase === "preparing"
                ? "Preparing…"
                : phase === "wallet"
                  ? "Confirm in wallet…"
                  : "Waiting…"
              : confirm === item.address
                ? "Tap again to send"
                : "Hold";
            return (
              <li
                key={item.address}
                className={cn(
                  "flex flex-col rounded-xl bg-elevated p-2 shadow-border",
                  (isTop || item.pinned) && "col-span-2 ring-1",
                  isTop && "ring-warn/50",
                  item.pinned && "ring-accent/50",
                )}
              >
                <div
                  className={cn(
                    "relative w-full overflow-hidden rounded-lg bg-surface",
                    isTop || item.pinned ? "aspect-[2/1]" : "aspect-square",
                  )}
                >
                  {item.pinned ? (
                    <span className="absolute left-1.5 top-1.5 z-10 inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[10px] font-semibold text-accent-fg">
                      <Pin className="size-3" />
                      PINNED
                    </span>
                  ) : isTop ? (
                    <span className="absolute left-1.5 top-1.5 z-10 inline-flex items-center gap-1 rounded-full bg-warn px-2 py-0.5 text-[10px] font-semibold text-black">
                      <Crown className="size-3" />
                      TOP
                    </span>
                  ) : null}
                  {item.image ? (
                    <img
                      src={item.image}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="size-full object-cover"
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                  ) : null}
                </div>
                <p className="mt-2 truncate text-xs font-medium">{item.name}</p>
                <p className="text-[11px] text-muted">
                  {item.value > 0
                    ? `Pool +${formatMtp(item.value, 2)} ${TOKEN_SYMBOL}`
                    : "No pool value yet"}
                </p>
                <Button
                  className="mt-2 w-full"
                  size="sm"
                  variant={confirm === item.address ? "primary" : "secondary"}
                  disabled={busy || working || item.value <= 0}
                  onClick={() => void hold(item)}
                >
                  {label}
                </Button>
              </li>
            );
          })}
        </ul>
        </>
      )}
      {error ? <p className="mt-3 text-xs text-danger">{error}</p> : null}
    </div>
  );
}
