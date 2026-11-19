import { Cpu, ListChecks, Pickaxe, Users, Wallet } from "lucide-react";
import { cn } from "@/lib/utils";

export const TABS = [
  { id: "mine", label: "Mine", icon: Pickaxe },
  { id: "boost", label: "Boost", icon: Cpu },
  { id: "tasks", label: "Tasks", icon: ListChecks },
  { id: "squad", label: "Squad", icon: Users },
  { id: "wallet", label: "Wallet", icon: Wallet },
] as const;

export type TabId = (typeof TABS)[number]["id"];

export function TabBar({
  value,
  onChange,
  hideTasks = false,
}: {
  value: TabId;
  onChange: (id: TabId) => void;
  /** True while an admin has hidden the Tasks section (/hidetasks). */
  hideTasks?: boolean;
}) {
  const tabs = hideTasks ? TABS.filter((tab) => tab.id !== "tasks") : TABS;
  return (
    <nav
      className={cn(
        "rgb-line rgb-line-top sticky bottom-0 z-20 grid gap-1 overflow-hidden border-t border-line bg-bg/95 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2.5",
        tabs.length === 4 ? "grid-cols-4" : "grid-cols-5",
      )}
      aria-label="Mini app"
    >
      {tabs.map((tab) => {
        const active = tab.id === value;
        const Icon = tab.icon;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={cn(
              "flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium tracking-wide transition-[color,background-color] duration-150",
              active ? "kb-tab-active text-accent" : "text-subtle hover:text-muted",
            )}
          >
            <Icon className="size-4" strokeWidth={active ? 2.3 : 1.8} />
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
}
