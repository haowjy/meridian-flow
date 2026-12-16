import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileChange, AgentPackageStatus } from "@meridian/contracts/agents";
import { FileDiff, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";
import { useAgentFileDocument } from "./agent-file-document";
import { FindingsChip } from "./FindingsChip";
import { usePackageReverts } from "./package-revert";
import type { PackageRef } from "./package-save";
import { SavedDiffDialog } from "./SavedDiffDialog";

export function PackageChanges({
  projectId,
  pkg,
  status,
  word,
  showLabel = false,
  writable = false,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus;
  word?: ReactNode;
  showLabel?: boolean;
  writable?: boolean;
}) {
  const [opened, setOpened] = useState<AgentFileChange | null>(null);
  const reverts = usePackageReverts(projectId);
  const documentOf = useAgentFileDocument(projectId);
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
    <>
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
                <button
                  type="button"
                  className="focus-ring flex min-w-0 flex-1 items-baseline gap-2 rounded-sm px-2 py-1 text-left text-xs hover:bg-ink-fill coarse:min-h-11 coarse:items-center"
                  onClick={() => {
                    close();
                    setOpened(change);
                  }}
                >
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-foreground",
                      change.change === "deleted" && "line-through",
                    )}
                  >
                    {change.path}
                  </span>
                  <ChangeWord change={change.change} />
                </button>
                {writable ? (
                  <IconButton
                    size="xs"
                    label={t`Discard changes to ${change.path}`}
                    disabled={reverts.isPending(pkg)}
                    onClick={() => {
                      close();
                      void reverts.revert(pkg, "saved", [change.path]);
                    }}
                  >
                    <X aria-hidden />
                  </IconButton>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </FindingsChip>
      <SavedDiffDialog
        projectId={projectId}
        pkg={pkg}
        saveId={status.saveId}
        change={opened}
        documentId={opened ? documentOf(pkg.level, opened.path) : null}
        onClose={() => setOpened(null)}
      />
    </>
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
