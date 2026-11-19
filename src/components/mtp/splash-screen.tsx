import type { CSSProperties } from "react";
import { RgbBackground } from "./rgb-background";

const BLOCKS = ["#ff3b6b", "#ff5f8a", "#ff8a5c", "#ffd45c", "#9dff6a", "#2bff88", "#34f0c0", "#4dc3ff", "#3d9bff", "#6c7bff", "#a56bff", "#ff3b6b"];

/** Loading screen shown while the app opens: RGB orbits and a block bar (no logo). */
export function SplashScreen({
  slow = false,
  failed = false,
  onRetry,
}: {
  slow?: boolean;
  failed?: boolean;
  onRetry?: () => void;
}) {
  return (
    <main className="splash-in relative flex min-h-svh flex-col items-center justify-center overflow-hidden px-6">
      <RgbBackground />
      <div className="relative z-10 flex flex-col items-center">
        <div className="relative flex size-[150px] items-center justify-center" aria-hidden="true">
          <span className="kb-orbit inset-0" style={{ "--c": "#ff3b6b", "--spd": "3.2s" } as CSSProperties}>
            <i />
          </span>
          <span className="kb-orbit inset-5" style={{ "--c": "#2bff88", "--spd": "2.3s", animationDirection: "reverse" } as CSSProperties}>
            <i />
          </span>
          <span className="kb-orbit inset-10" style={{ "--c": "#3d9bff", "--spd": "1.6s" } as CSSProperties}>
            <i />
          </span>
          <span className="kb-core block size-8 rounded-full" />
        </div>

        <h1 className="rgb-text mt-7 font-display text-[28px] font-bold uppercase tracking-[0.28em]">KINGY Miner</h1>
        <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.32em] text-subtle">Mine · Hold · Level up</p>

        <div className="mt-8 flex h-6 items-end gap-1" aria-hidden="true">
          {BLOCKS.map((c, i) => (
            <span key={i} className="kb-block" style={{ "--c": c, "--d": `${i * 0.1}s` } as CSSProperties} />
          ))}
        </div>

        {slow || failed ? (
          <div className="mt-5 flex flex-col items-center gap-3">
            <p className="text-[12px] text-muted">
              {failed ? "Could not connect. Check your internet and try again." : "Taking a little longer than usual…"}
            </p>
            <button
              type="button"
              onClick={() => (onRetry ? onRetry() : window.location.reload())}
              className="h-10 rounded-lg bg-accent px-6 text-sm font-semibold text-accent-fg"
            >
              Try again
            </button>
          </div>
        ) : (
          <p className="mt-5 text-[12px] text-muted">Getting your miner ready…</p>
        )}
      </div>
    </main>
  );
}
