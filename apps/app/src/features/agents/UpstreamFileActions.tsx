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
import { cn } from "@/lib/utils";
import type { PackageRef } from "./package-save";
import { SavedDiffDialog } from "./SavedDiffDialog";
import { useTakeUpstreamFile } from "./take-upstream-file";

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
  const takeUpstream = useTakeUpstreamFile(projectId);
  const [compareOpen, setCompareOpen] = useState(false);
  const takingUpstream = takeUpstream.isPending(pkg.level, path);
  return (
    <>
      {!touch ? (
        <span className="hidden items-center gap-1 sm:inline-flex">
          <Button
            type="button"
            variant="quiet"
            size="meta"
            className="-my-1"
            onClick={() => setCompareOpen(true)}
          >
            <Trans>Compare with upstream</Trans>
          </Button>
          {writable ? (
            <Button
              type="button"
              variant="quiet"
              size="meta"
              className="-my-1"
              disabled={takingUpstream}
              onClick={() => void takeUpstream.take({ level: pkg.level, path })}
            >
              {takingUpstream ? <Trans>Taking…</Trans> : <Trans>Take upstream's</Trans>}
            </Button>
          ) : null}
        </span>
      ) : null}
      <span className={touch ? "inline-flex" : "inline-flex sm:hidden"}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip
              asChild
              tone="neutral"
              className={cn("focus-ring cursor-pointer", touch ? "h-11" : "coarse:h-11")}
            >
              <button type="button" aria-label={t`Upstream actions`}>
                <FileDiff aria-hidden className="size-3" />
                <Trans>Upstream</Trans>
              </button>
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setCompareOpen(true)}>
              <FileDiff aria-hidden className="size-4" />
              <Trans>Compare with upstream</Trans>
            </DropdownMenuItem>
            {writable ? (
              <DropdownMenuItem
                disabled={takingUpstream}
                onSelect={() => void takeUpstream.take({ level: pkg.level, path })}
              >
                <RotateCcw aria-hidden className="size-4" />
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
