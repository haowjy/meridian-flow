import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileChange, AgentPackageStatus } from "@meridian/contracts/agents";
import { FileDiff } from "lucide-react";
import type { ReactNode } from "react";
import type { AgentActionSurface } from "@/client/query/agent-commands";
import { cn } from "@/lib/utils";
import { useShowAgentFile } from "./agent-compare";
import { FindingsChip } from "./FindingsChip";
import { PackageRevertAction, usePackageReverts } from "./PackageRevertAction";
import type { PackageRef } from "./package-reference";

export function PackageChanges({
  projectId,
  pkg,
  status,
  word,
  showLabel = false,
  revertSurface,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus;
  word?: ReactNode;
  showLabel?: boolean;
  revertSurface?: AgentActionSurface;
}) {
  const reverts = usePackageReverts(projectId, revertSurface ?? "package");
  const show = useShowAgentFile(projectId);
  const { changes } = status;
  const count = !status.saveId
    ? plural(changes.length, {
        one: "# new file, never saved",
        other: "# new files, never saved",
      })
    : plural(changes.length, {
        one: "# file changed since the last save",
        other: "# files changed since the last save",
      });
  return (
    <FindingsChip
      tone="neutral"
      word={
        word ?? (
          <>
            <FileDiff aria-hidden className="size-3" />
            {showLabel ? <Trans>Unsaved changes</Trans> : null}
            <span className="tabular-nums">{changes.length}</span>
          </>
        )
      }
      label={word || showLabel ? undefined : count}
      heading={count}
    >
      {(close) => (
        <ul className="flex max-h-80 flex-col overflow-y-auto">
          {changes.map((change) => (
            <li key={change.path} className="flex items-center">
              {change.change === "deleted" ? (
                <span className="flex min-w-0 flex-1 items-baseline gap-2 px-2 py-1 text-xs coarse:min-h-11 coarse:items-center">
                  <span className="min-w-0 flex-1 truncate text-foreground line-through">
                    {change.path}
                  </span>
                  <ChangeWord change={change.change} />
                </span>
              ) : (
                <button
                  type="button"
                  className="focus-ring flex min-w-0 flex-1 items-baseline gap-2 rounded-sm px-2 py-1 text-left text-xs hover:bg-ink-fill coarse:min-h-11 coarse:items-center"
                  onClick={() => {
                    close();
                    // An added file has no saved text to compare with.
                    show(pkg.level, change.path, change.change === "added" ? undefined : "saved");
                  }}
                >
                  <span className="min-w-0 flex-1 truncate text-foreground">{change.path}</span>
                  <ChangeWord change={change.change} />
                </button>
              )}
              {revertSurface ? (
                <PackageRevertAction
                  action={reverts(pkg, "saved", [change.path])}
                  label={t`Discard changes to ${change.path}`}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </FindingsChip>
  );
}

function ChangeWord({ change }: { change: AgentFileChange["change"] }) {
  const [word, tone] =
    change === "added"
      ? [t`added`, "text-jade-text"]
      : change === "deleted"
        ? [t`deleted`, "text-destructive"]
        : [t`changed`, "text-muted-foreground"];
  return <span className={cn("shrink-0", tone)}>{word}</span>;
}
