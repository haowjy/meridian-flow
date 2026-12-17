import { t } from "@lingui/core/macro";
import { cn } from "@/lib/utils";

export type AgentKind = "agent" | "skill";

export function AgentKindToggle({
  value,
  onChange,
  agentCount,
  skillCount,
  className,
}: {
  value: AgentKind;
  onChange: (kind: AgentKind) => void;
  agentCount: string | number;
  skillCount: string | number;
  className?: string;
}) {
  return (
    <fieldset
      aria-label={t`Filter by type`}
      className={cn("m-0 flex items-center gap-1 rounded-md border-0 bg-ink-fill p-0.5", className)}
    >
      {(
        [
          { id: "agent", label: t`Agents`, count: agentCount },
          { id: "skill", label: t`Skills`, count: skillCount },
        ] as const
      ).map((pill) => {
        const active = value === pill.id;
        return (
          <button
            key={pill.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(pill.id)}
            className={cn(
              "focus-ring flex h-6 flex-1 items-center justify-center gap-1 rounded-sm px-1.5 text-xs font-medium transition-colors",
              active
                ? "bg-card text-foreground shadow-raise"
                : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
            )}
          >
            <span>{pill.label}</span>
            <span className="text-[11px] font-normal text-muted-foreground tabular-nums">
              {pill.count}
            </span>
          </button>
        );
      })}
    </fieldset>
  );
}
