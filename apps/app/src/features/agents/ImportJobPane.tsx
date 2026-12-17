import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Loader2 } from "lucide-react";
import { type AgentCommand, useAgentCommands } from "@/client/query/agent-commands";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { scopeLabelOf } from "./agents-flat-list";
import {
  importFetchErrorMessage,
  isRetryableImportFetchError,
  selectAgentsManagerItem,
} from "./agents-manager-store";
import { PaneScrollBody } from "./PackageOverviewPane";

export function ImportJobPane({
  job,
  projectId,
}: {
  job: AgentCommand<"agent_import">;
  projectId: string;
}) {
  const commands = useAgentCommands(projectId, "manager");
  const code =
    job.outcome?.status === "never"
      ? (job.outcome.result as { error?: { code?: string } } | undefined)?.error?.code
      : undefined;
  const chooseAgain = code === "upload-expired" || code === "upload-changed";
  const retryable = isRetryableImportFetchError(code);
  const reason = code ? importFetchErrorMessage(code) : undefined;
  const message = reason
    ? job.body.title
      ? t`Couldn't import ${job.body.title}. ${reason}`
      : reason
    : job.body.title
      ? t`Couldn't import ${job.body.title}. Try again.`
      : t`Couldn't import. Try again.`;
  return (
    <PaneScrollBody className="gap-5">
      <header>
        <h2 className={cn(role.sectionHeading, "wrap-anywhere")}>{job.body.title}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{scopeLabelOf(job.body.ref.level)}</p>
      </header>
      {job.state !== "never" ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden className="size-4 motion-safe:animate-spin" />{" "}
          <Trans>Importing…</Trans>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <p role="alert" className="mr-1 text-sm text-destructive">
            {message}
          </p>
          {chooseAgain ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => selectAgentsManagerItem(projectId, { kind: "import" })}
            >
              <Trans>Choose .zip again</Trans>
            </Button>
          ) : retryable ? (
            <Button variant="outline" size="sm" onClick={() => commands.retry(job.id)}>
              <Trans>Retry</Trans>
            </Button>
          ) : null}
          <Button variant="quiet" size="sm" onClick={() => commands.dismiss(job)}>
            <Trans>Dismiss</Trans>
          </Button>
        </div>
      )}
    </PaneScrollBody>
  );
}
