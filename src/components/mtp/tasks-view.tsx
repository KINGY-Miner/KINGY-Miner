import { useEffect, useState } from "react";
import { Check, ExternalLink, Loader2, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DAILY_BONUS, DEFAULT_TASK_COOLDOWN_MS, REACT_CLAIM_MS, TOKEN_SYMBOL } from "@/lib/mtp/config";
import type { MinerView, TaskDef } from "@/lib/mtp/types";
import { cn } from "@/lib/utils";
import { openExternal } from "./telegram";

export function TasksView({
  view,
  busy,
  onOpenTask,
  onComplete,
  onDaily,
  adBusy = false,
  onWatchAd,
}: {
  view: MinerView;
  busy: boolean;
  onOpenTask: (task: TaskDef) => void;
  onComplete: (taskId: string) => void;
  onDaily: () => void;
  /** A rewarded ad is loading or playing. */
  adBusy?: boolean;
  onWatchAd?: () => void;
}) {
  const official = view.tasks.filter((t) => t.category === "official");
  const partner = view.tasks.filter((t) => t.category === "partner");
  return (
    <section className="flex flex-col gap-5 px-4 pb-6 pt-3">
      <header>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Tasks</h1>
        <p className="mt-1 text-sm text-muted">
          Credits land in the pool instantly. Join-channel tasks are verified on Telegram. Reaction tasks
          use a 15s wait — they cannot be verified by the bot.
        </p>
      </header>

      <StreakStrip view={view} busy={busy} onDaily={onDaily} />

      {view.ads?.enabled && (view.ads.rewardBlock || view.ads.monetagZone) && onWatchAd ? (
        <WatchAdCard view={view} busy={busy || adBusy} loading={adBusy} onWatch={onWatchAd} />
      ) : null}

      <TaskGroup
        title="Official"
        tasks={official}
        view={view}
        busy={busy}
        onOpenTask={onOpenTask}
        onComplete={onComplete}
      />
      <TaskGroup
        title="Partner"
        tasks={partner}
        view={view}
        busy={busy}
        onOpenTask={onOpenTask}
        onComplete={onComplete}
      />
    </section>
  );
}

function WatchAdCard({
  view,
  busy,
  loading,
  onWatch,
}: {
  view: MinerView;
  busy: boolean;
  loading: boolean;
  onWatch: () => void;
}) {
  const { reward, dailyLimit, todayCount } = view.ads;
  const full = todayCount >= dailyLimit;
  const pct = dailyLimit > 0 ? Math.min(1, todayCount / dailyLimit) : 1;
  return (
    <div className="rounded-2xl bg-surface p-4 shadow-border">
      <div className="flex items-center gap-3">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
          <Play className="size-5 translate-x-px" fill="currentColor" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Watch ad &amp; earn</p>
          <p className="mt-0.5 text-xs text-muted">
            +{reward} {TOKEN_SYMBOL} per ad · today {Math.min(todayCount, dailyLimit)}/{dailyLimit}
          </p>
        </div>
        <Button size="sm" disabled={busy || full} onClick={onWatch}>
          {loading ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              Loading…
            </>
          ) : full ? (
            "Done"
          ) : (
            "Watch"
          )}
        </Button>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct * 100}%` }} />
      </div>
      {full ? <p className="mt-2 text-xs text-muted">Daily limit reached · come back tomorrow</p> : null}
    </div>
  );
}

function StreakStrip({
  view,
  busy,
  onDaily,
}: {
  view: MinerView;
  busy: boolean;
  onDaily: () => void;
}) {
  const streak = view.miner.dailyStreak || 0;
  const filled = view.dailyReady ? Math.min(streak, 6) : Math.min(streak, 7);
  return (
    <div className="rounded-2xl bg-surface p-4 shadow-border">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Daily check-in</p>
          <p className="mt-0.5 text-xs text-muted">
            Streak {streak} · best {view.miner.dailyBest || 0} · +{DAILY_BONUS} {TOKEN_SYMBOL}
          </p>
        </div>
        <Button size="sm" disabled={busy || !view.dailyReady} onClick={onDaily}>
          {view.dailyReady ? "Claim" : "Done"}
        </Button>
      </div>
      <ol className="mt-3 grid grid-cols-7 gap-1.5">
        {Array.from({ length: 7 }, (_, i) => (
          <li
            key={i}
            className={cn(
              "flex h-8 items-center justify-center rounded-md text-[11px] tabular-nums",
              i < filled ? "bg-mint/25 text-mint" : "bg-elevated text-subtle",
            )}
          >
            {i + 1}
          </li>
        ))}
      </ol>
    </div>
  );
}

function TaskGroup({
  title,
  tasks,
  view,
  busy,
  onOpenTask,
  onComplete,
}: {
  title: string;
  tasks: TaskDef[];
  view: MinerView;
  busy: boolean;
  onOpenTask: (task: TaskDef) => void;
  onComplete: (taskId: string) => void;
}) {
  return (
    <div>
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      {tasks.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No {title.toLowerCase()} tasks yet.</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-2">
          {tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              view={view}
              busy={busy}
              onOpenTask={onOpenTask}
              onComplete={onComplete}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function TaskCard({
  task,
  view,
  busy,
  onOpenTask,
  onComplete,
}: {
  task: TaskDef;
  view: MinerView;
  busy: boolean;
  onOpenTask: (task: TaskDef) => void;
  onComplete: (taskId: string) => void;
}) {
  const cooldownMs = task.cooldownMs ?? DEFAULT_TASK_COOLDOWN_MS;
  const lastClaim = view.miner.taskClaims?.[task.id];
  const cooldownUntil = lastClaim !== undefined ? lastClaim + cooldownMs : 0;
  const oneTimeDone = lastClaim !== undefined && cooldownMs <= 0;
  const startedAt = view.miner.taskStarts?.[task.id];
  const needsTimer = task.verification !== "join_channel";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const ticking = cooldownUntil > now || (needsTimer && startedAt && !oneTimeDone);
    if (!ticking) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [cooldownUntil, needsTimer, startedAt, oneTimeDone, now]);
  const onCooldown = cooldownUntil > now;
  const waited = startedAt ? now - startedAt : 0;
  const timerReady = !needsTimer || waited >= REACT_CLAIM_MS;
  const remaining = Math.max(0, Math.ceil((REACT_CLAIM_MS - waited) / 1000));
  const done = oneTimeDone || onCooldown;
  const ready = !done && timerReady;
  const cooldownLabel =
    cooldownUntil - now >= 3_600_000
      ? `${Math.ceil((cooldownUntil - now) / 3_600_000)}h`
      : `${Math.max(1, Math.ceil((cooldownUntil - now) / 60_000))}m`;
  return (
    <li className="rounded-xl bg-surface p-3 shadow-border">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{task.title}</p>
          <p className="mt-0.5 text-xs text-muted">{task.detail}</p>
        </div>
        <span className="shrink-0 rounded-md bg-elevated px-2 py-1 text-xs tabular-nums text-fg">
          +{task.reward} {TOKEN_SYMBOL}
        </span>
      </div>
      <div className="mt-3 flex gap-2">
        {task.link ? (
          <button
            type="button"
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-elevated text-sm font-medium text-fg shadow-border"
            onClick={() => {
              onOpenTask(task);
              openExternal(task.link);
            }}
          >
            Open
            <ExternalLink className="size-3.5 text-muted" />
          </button>
        ) : null}
        <Button
          className={cn("flex-1", done && "opacity-60")}
          variant={done ? "secondary" : "primary"}
          disabled={busy || done || (needsTimer && !ready)}
          onClick={() => onComplete(task.id)}
        >
          {oneTimeDone ? (
            <>
              <Check className="size-4" />
              Done
            </>
          ) : onCooldown ? (
            `Available in ${cooldownLabel}`
          ) : needsTimer && startedAt && !ready ? (
            `Wait ${remaining}s`
          ) : (
            "Claim"
          )}
        </Button>
      </div>
    </li>
  );
          }
