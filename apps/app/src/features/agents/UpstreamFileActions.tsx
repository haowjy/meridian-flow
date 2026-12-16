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
import { usePackageReverts } from "./package-revert";
import type { PackageRef } from "./package-save";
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
  const takeUpstream = usePackageReverts(projectId);
  const [compareOpen, setCompareOpen] = useState(false);
  const takingUpstream = takeUpstream.isPending(pkg);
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
          {writable ? (
            <Button
              type="button"
              variant="quiet"
              size="xs"
              disabled={takingUpstream}
              onClick={() => void takeUpstream.revert(pkg, "upstream", [path])}
            >
              {takingUpstream ? <Trans>Taking…</Trans> : <Trans>Take upstream's</Trans>}
            </Button>
          ) : null}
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
              <DropdownMenuItem
                disabled={takingUpstream}
                onSelect={() => void takeUpstream.revert(pkg, "upstream", [path])}
              >
                <RotateCcw aria-hidden />
                {takingUpstream ? <Trans>Taking…</Trans> : <Trans>Take upstream's</Trans>}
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
