import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentPackageStatus } from "@meridian/contracts/agents";
import { FileDiff, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PackageRevertAction, usePackageReverts } from "./PackageRevertAction";
import type { PackageRef } from "./package-reference";
import { SavedDiffDialog } from "./SavedDiffDialog";

export function UpstreamFileActions({
  projectId,
  pkg,
  path,
  status,
  documentId,
  writable,
  touch = false,
}: {
  projectId: string;
  pkg: PackageRef;
  path: string;
  status: AgentPackageStatus;
  documentId: string;
  writable: boolean;
  touch?: boolean;
}) {
  const action = usePackageReverts(projectId, `upstream:${path}`)(pkg, "upstream", [path]);
  const [compareOpen, setCompareOpen] = useState(false);
  if (status.import?.uploadName)
    return (
      <Chip>
        <Trans>Edited since import</Trans>
      </Chip>
    );
  return (
    <>
      {!touch ? (
        <span className="hidden items-center gap-1 sm:inline-flex">
          <Button type="button" variant="quiet" size="xs" onClick={() => setCompareOpen(true)}>
            <Trans>Compare with upstream</Trans>
          </Button>
          {writable ? <PackageRevertAction available action={action} /> : null}
        </span>
      ) : null}
      <span className={touch ? "inline-flex" : "inline-flex sm:hidden"}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip asChild tone="neutral" interactive>
              <button type="button" aria-label={t`Upstream actions`}>
                <FileDiff aria-hidden className="size-3" />
                <Trans>Upstream</Trans>
              </button>
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setCompareOpen(true)}>
              <FileDiff aria-hidden />
              <Trans>Compare with upstream</Trans>
            </DropdownMenuItem>
            {writable ? (
              <DropdownMenuItem disabled={action.pending} onSelect={action.act}>
                <RotateCcw aria-hidden />
                {action.failure ? (
                  <Trans>Retry</Trans>
                ) : action.undoable ? (
                  <Trans>Undo</Trans>
                ) : (
                  action.label
                )}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
      <SavedDiffDialog
        projectId={projectId}
        pkg={pkg}
        saveId={status.saveId}
        change={compareOpen ? { path, change: "changed" } : null}
        documentId={documentId}
        compareWith="upstream"
        upstreamCommit={status.import?.commit ?? null}
        onClose={() => setCompareOpen(false)}
      />
    </>
  );
}
