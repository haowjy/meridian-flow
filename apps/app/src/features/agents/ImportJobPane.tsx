import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useAccountId } from "@/client/account/account-context";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { scopeLabelOf } from "./agents-flat-list";
import { dismissImportJob, type ImportJob, retryAgentImport } from "./agents-manager-store";
import { PaneScrollBody } from "./PackageOverviewPane";

export function ImportJobPane({ job, projectId }: { job: ImportJob; projectId: string }) {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  const id = job.request.operationId;
  return (
    <PaneScrollBody className="gap-5">
      <header>
        <h2 className={cn(role.sectionHeading, "wrap-anywhere")}>{job.title}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{scopeLabelOf(job.request.level)}</p>
      </header>
      {job.status.kind === "pending" ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" />{" "}
          <Trans>Importing…</Trans>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <p role="alert" className="mr-1 text-sm text-destructive">
            {job.status.kind === "refused" && job.status.reason
              ? t`Couldn't import: ${job.status.reason}`
              : t`Couldn't import`}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => retryAgentImport(projectId, queryClient, accountId, id)}
          >
            <Trans>Retry</Trans>
          </Button>
          {job.status.kind === "refused" ? (
            <Button variant="quiet" size="sm" onClick={() => dismissImportJob(projectId, id)}>
              <Trans>Dismiss</Trans>
            </Button>
          ) : null}
        </div>
      )}
    </PaneScrollBody>
  );
}
