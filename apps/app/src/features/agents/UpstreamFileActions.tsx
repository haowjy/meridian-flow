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
  const action = usePackageReverts(projectId, `file:${path}`, documentId)(pkg, "upstream", [path]);
  const [compareOpen, setCompareOpen] = useState(false);
  return (
    <>
      {!touch ? (
        <span className="hidden shrink-0 items-center gap-1 @lg:inline-flex">
          <Button type="button" variant="quiet" size="xs" onClick={() => setCompareOpen(true)}>
            <Trans>Compare with original</Trans>
          </Button>
          {writable ? <PackageRevertAction action={action} /> : null}
        </span>
      ) : null}
      <span className={touch ? "inline-flex shrink-0" : "inline-flex shrink-0 @lg:hidden"}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip asChild tone="neutral" interactive>
              <button type="button" aria-label={t`Original version actions`}>
                <FileDiff aria-hidden className="size-3" />
                <Trans>Original</Trans>
              </button>
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setCompareOpen(true)}>
              <FileDiff aria-hidden />
              <Trans>Compare with original</Trans>
            </DropdownMenuItem>
            {writable ? (
              <DropdownMenuItem disabled={action.pending} onSelect={action.apply}>
                <RotateCcw aria-hidden />
                {action.label}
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
