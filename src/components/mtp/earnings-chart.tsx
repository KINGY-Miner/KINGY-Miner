import { useEffect, useState } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { EarningsPoint } from "@/lib/mtp/types";
import { TOKEN_SYMBOL } from "@/lib/mtp/config";

export function EarningsChart({
  series,
  compact = false,
}: {
  series: EarningsPoint[];
  compact?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const hasData = series.some((row) => row.amount > 0);
  if (!mounted) {
    return <div className={compact ? "h-12 rounded-lg bg-elevated" : "h-40 rounded-xl bg-elevated"} />;
  }
  if (!hasData) {
    if (compact) return <div className="h-12 rounded-lg bg-elevated" />;
    return (
      <p className="rounded-xl bg-elevated px-3 py-8 text-center text-sm text-muted">
        Claim mining rewards to see your 7-day performance.
      </p>
    );
  }
  if (compact) {
    return (
      <div className="h-12">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={series} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
            <Area
              type="monotone"
              dataKey="amount"
              stroke="var(--color-mint)"
              fill="color-mix(in oklab, var(--color-mint) 22%, transparent)"
              strokeWidth={2}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    );
  }
  return (
    <div className="h-40">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <XAxis dataKey="day" tick={{ fill: "currentColor", fontSize: 10 }} stroke="transparent" />
          <YAxis hide />
          <Tooltip
            contentStyle={{
              background: "var(--color-elevated)",
              border: "1px solid color-mix(in oklab, var(--color-fg) 12%, transparent)",
              borderRadius: 8,
              color: "var(--color-fg)",
              fontSize: 12,
            }}
            formatter={(value) => [`${Number(value).toFixed(2)} ${TOKEN_SYMBOL}`, "Claimed"]}
          />
          <Area
            type="monotone"
            dataKey="amount"
            stroke="var(--color-mint)"
            fill="color-mix(in oklab, var(--color-mint) 22%, transparent)"
            strokeWidth={2}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
