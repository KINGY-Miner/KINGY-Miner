import { Share2, Sparkles, Zap } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { APP_NAME, TOKEN_SYMBOL } from "@/lib/mtp/config";
import { formatMtp, formatThs } from "@/lib/utils";
import type { LevelUpDetail } from "./notify-diff";

/**
 * Full-screen takeover shown right after a level-up. Purely visual — the level change
 * itself already happened server-side; this is just the celebration.
 */
export function LevelUpOverlay({
  detail,
  onClose,
}: {
  detail: LevelUpDetail;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function share() {
    const text = `I just hit Level ${detail.level} on ${APP_NAME}! ⚡`;
    try {
      if (navigator.share) {
        await navigator.share({ text });
        return;
      }
      throw new Error("no share sheet");
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        toast.success("Copied — paste it anywhere to share");
      } catch {
        /* clipboard unavailable; silently skip */
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-bg/97 px-6 text-center backdrop-blur-sm"
      style={{
        paddingTop: "max(1.5rem, env(safe-area-inset-top))",
        paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))",
      }}
    >
      <span className="flex items-center gap-2 rounded-full bg-mint/15 px-3 py-1 text-xs font-medium text-mint">
        <Sparkles className="size-3.5" />
        Achievement Unlocked
        <Sparkles className="size-3.5" />
      </span>

      <div>
        <p className="text-sm font-medium uppercase tracking-[0.3em] text-subtle">Level Up</p>
        <p className="mt-2 font-display text-7xl font-bold tabular-nums text-mint drop-shadow-[0_0_24px_rgba(125,190,168,0.45)]">
          {detail.level}
        </p>
      </div>

      <p className="flex items-center gap-1.5 text-sm font-medium text-fg">
        <Zap className="size-4 text-mint" />
        Mining speed boosted!
      </p>

      <div className="grid w-full max-w-xs grid-cols-2 gap-2">
        <div className="rounded-xl bg-surface px-3 py-3 shadow-border">
          <p className="text-[11px] uppercase tracking-[0.14em] text-subtle">New Hashrate</p>
          <p className="mt-1 font-display text-lg font-semibold tabular-nums">{formatThs(detail.ths)}</p>
          <p className="text-[11px] text-mint">+{formatThs(detail.thsGain)}</p>
        </div>
        <div className="rounded-xl bg-surface px-3 py-3 shadow-border">
          <p className="text-[11px] uppercase tracking-[0.14em] text-subtle">Daily Output</p>
          <p className="mt-1 font-display text-lg font-semibold tabular-nums">
            +{formatMtp(detail.dailyGain, 1)}
          </p>
          <p className="text-[11px] text-muted">{TOKEN_SYMBOL} / day</p>
        </div>
      </div>

      <div className="flex w-full max-w-xs flex-col gap-2">
        <Button className="w-full" onClick={onClose}>
          Continue Mining
        </Button>
        <Button variant="secondary" className="w-full" onClick={() => void share()}>
          <Share2 className="size-4" />
          Share Achievement
        </Button>
      </div>
    </div>
  );
      }
