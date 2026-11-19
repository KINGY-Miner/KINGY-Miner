import type { CSSProperties } from "react";
/**
 * Animated RGB background for the whole mini app.
 * Only transform and opacity are animated (no blur, no filters), so it stays smooth on phones,
 * and everything stops when the device asks for reduced motion.
 */
const DOTS = [
  { left: 6, c: "r", dur: 15, delay: 0, dx: 14 },
  { left: 16, c: "g", dur: 19, delay: 4, dx: -18 },
  { left: 27, c: "b", dur: 13, delay: 8, dx: 12 },
  { left: 38, c: "r", dur: 21, delay: 2, dx: -10 },
  { left: 49, c: "g", dur: 16, delay: 11, dx: 20 },
  { left: 58, c: "b", dur: 18, delay: 6, dx: -16 },
  { left: 68, c: "r", dur: 14, delay: 13, dx: 10 },
  { left: 77, c: "g", dur: 20, delay: 1, dx: -12 },
  { left: 86, c: "b", dur: 17, delay: 9, dx: 18 },
  { left: 94, c: "r", dur: 22, delay: 5, dx: -14 },
] as const;

export function RgbBackground() {
  return (
    <div className="kb-bg" aria-hidden="true">
      <div className="kb-gridwrap" />
      <span className="kb-blob kb-blob-r" />
      <span className="kb-blob kb-blob-g" />
      <span className="kb-blob kb-blob-b" />
      <span className="kb-sweep" />
      {DOTS.map((d, i) => (
        <span
          key={i}
          className={`kb-dot kb-dot-${d.c}`}
          style={
            {
              left: `${d.left}%`,
              "--dur": `${d.dur}s`,
              "--delay": `-${d.delay}s`,
              "--dx": `${d.dx}px`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
