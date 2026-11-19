import { Cog, Wrench } from "lucide-react";

/** Full-screen page shown while the admin has maintenance mode on. */
export function MaintenanceScreen({ text }: { text: string }) {
  return (
    <main className="splash-in relative flex min-h-svh flex-col items-center justify-center overflow-hidden bg-bg px-6 text-center">
      <div className="splash-glow pointer-events-none absolute left-1/2 top-1/2 size-[380px] -translate-x-1/2 -translate-y-[60%] rounded-full" />
      <div className="relative z-10 flex w-full max-w-[340px] flex-col items-center">
        <div className="relative h-[150px] w-[190px]">
          <Cog className="maint-gear absolute left-0 top-6 size-[96px] text-accent/70" strokeWidth={1.5} />
          <Cog className="maint-gear-rev absolute right-0 top-0 size-[78px] text-subtle" strokeWidth={1.5} />
          <Cog className="maint-gear absolute bottom-0 right-6 size-[54px] text-gold" strokeWidth={1.7} />
          <div className="maint-wrench absolute left-1/2 top-1/2 flex size-[58px] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-elevated shadow-[0_6px_18px_rgba(0,0,0,0.6)] ring-2 ring-accent/50">
            <Wrench className="size-7 text-accent" strokeWidth={2.2} />
          </div>
        </div>
        <span className="mt-4 inline-flex items-center gap-2 rounded-full bg-elevated px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-gold ring-1 ring-line">
          <span className="maint-dot size-2 rounded-full bg-gold" />
          Updates in progress
        </span>
        <h1 className="mt-4 font-display text-[26px] font-bold leading-tight">We are upgrading KINGY Miner</h1>
        <p className="mt-2 text-[14px] leading-snug text-muted">
          Our team is polishing things behind the scenes to make your experience even better. We will be back very soon.
        </p>
        {text ? <p className="card-pro mt-4 w-full px-4 py-3 text-[14px] font-semibold leading-snug">{text}</p> : null}
        <div className="mt-6 h-[4px] w-48 overflow-hidden rounded-full bg-line">
          <div className="splash-bar h-full w-1/2 rounded-full bg-gradient-to-r from-accent/20 via-accent to-accent/20" />
        </div>
        <p className="mt-3 text-[12px] text-subtle">Your balance and level are safe. No action needed.</p>
      </div>
    </main>
  );
}
