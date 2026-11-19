import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { MinerView } from "@/lib/mtp/types";
import { diffView, type LevelUpDetail } from "./notify-diff";
import { playBell, unlockAudio } from "./sound";

/** Shows a popup + bell whenever something changes in the miner's data (claims, payouts, referrals, ...). */
export function useViewNotifications(
  view: MinerView | null,
  onLevelUp?: (detail: LevelUpDetail) => void,
): void {
  const previous = useRef<MinerView | null>(null);

  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("touchstart", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("touchstart", unlock);
    };
  }, []);

  useEffect(() => {
    if (!view) return;
    const before = previous.current;
    previous.current = view;
    if (!before || before.miner.id !== view.miner.id) return; // first load: nothing to announce
    const notices = diffView(before, view);
    if (notices.length === 0) return;
    for (const notice of notices) {
      // Level-up gets the full-screen overlay instead of a toast — the caller still
      // decides whether/how to show it.
      if (notice.levelUp) {
        onLevelUp?.(notice.levelUp);
        continue;
      }
      if (notice.tone === "error") toast.error(notice.text);
      else if (notice.tone === "info") toast(notice.text);
      else toast.success(notice.text);
    }
    playBell(notices[0]!.kind);
  }, [view]);
}
