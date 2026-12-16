import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentPackageStatus,
  agentsLocationOf,
  saveOutcomeSchema,
} from "@meridian/contracts/agents";
import { type ProjectContextTreeScheme, sourceAddress } from "@meridian/contracts/protocol";
import type { ReactNode } from "react";
import {
  sameAgentPackage,
  useAgentCommandRecords,
  useAgentCommands,
} from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { RowWord } from "@/components/app/RowWord";
import { Button } from "@/components/ui/button";
import { LabelNote } from "@/components/ui/marks";
import { FindingsChip } from "./FindingsChip";
import { PackageActionReceipts } from "./PackageActionReceipts";
import { PackageChanges } from "./PackageChanges";
import { PackageRevertAction, usePackageReverts } from "./PackageRevertAction";
import { type PackageRef, packageFolderOf, packageLabel, statusOf } from "./package-reference";
import { notSavedCount, SaveResult, saveResultHeading } from "./SaveResult";

export function PackageSave({
  projectId,
  pkg,
  status,
  look = "package",
  before,
  onOpenFile,
  filePath,
  documentId,
  localChange = false,
  surface: atSurface,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus | undefined;
  look?: "package" | "file" | "overview";
  before?: ReactNode;
  onOpenFile?: () => void;
  filePath?: string;
  documentId?: string;
  localChange?: boolean;
  surface?: string;
}) {
  const surface = atSurface ?? (filePath ? `file:${filePath}` : look);
  const saves = useAgentCommands(projectId, surface, documentId);
  const records = useAgentCommandRecords(projectId);
  const record = saves.record("agent_save", pkg);
  const outcome =
    record?.state === "done" && (record.body.editDigest === status?.editDigest || !status)
      ? saveOutcomeSchema
          .optional()
          .parse((record.outcome?.result as { outcomes?: unknown[] } | undefined)?.outcomes?.[0])
      : undefined;
  const reverts = usePackageReverts(projectId, surface, documentId);
  const discard = reverts(pkg, "saved", filePath ? [filePath] : undefined);
  const label = packageLabel(pkg);
  const pendingLocalChange =
    localChange &&
    !records.some(
      (record) =>
        record.state === "sending" &&
        sameAgentPackage(pkg, record.body.ref) &&
        (record.kind === "agent_save" || record.kind === "agent_revert"),
    );
  const unsaved = pendingLocalChange || status?.state === "unsaved" || status?.state === "removed";
  const count = outcome ? notSavedCount(outcome) : 0;
  const notSaved = count ? plural(count, { one: "# not saved", other: "# not saved" }) : null;
  const compact = Boolean(notSaved && look === "package");
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-1" data-package-save>
      {before}
      {unsaved ? (
        status?.changes.length ? (
          <PackageChanges
            projectId={projectId}
            pkg={pkg}
            status={status}
            word={look === "file" ? <Trans>Unsaved</Trans> : undefined}
            showLabel={look === "overview"}
            writable={look !== "file"}
          />
        ) : (
          <LabelNote className="shrink-0 px-1">
            <Trans>Unsaved</Trans>
          </LabelNote>
        )
      ) : null}
      {record?.state === "sending" ? (
        <span role="status" className="px-1 text-muted-foreground text-xs">
          <Trans>Saving…</Trans>
        </span>
      ) : null}
      {outcome && !pendingLocalChange ? (
        <FindingsChip
          tone={count ? "destructive" : "neutral"}
          heading={saveResultHeading(outcome)}
          label={compact ? (notSaved ?? undefined) : undefined}
          word={
            compact ? (
              <span className="tabular-nums">{count}</span>
            ) : (
              (notSaved ?? (outcome.outcome === "saved" ? t`Saved` : t`No changes`))
            )
          }
        >
          {(close) => (
            <div className="max-h-[min(24rem,calc(100dvh-5rem))] overflow-y-auto">
              <SaveResult
                outcome={outcome}
                projectId={projectId}
                onOpen={() => {
                  close();
                  onOpenFile?.();
                }}
              />
            </div>
          )}
        </FindingsChip>
      ) : null}
      {(status && unsaved && record?.state !== "sending") || record?.state === "never" ? (
        record?.state === "never" ? (
          <RowWord
            tone="warning"
            word={<Trans>Retry</Trans>}
            label={t`Retry saving ${label}`}
            sentence={t`Couldn't save`}
            onAction={() => saves.retry(record.id)}
          />
        ) : (
          <Button
            type="button"
            variant="quiet"
            size="xs"
            aria-label={t`Save ${label}`}
            className="text-jade-text"
            onClick={(event) => {
              event.stopPropagation();
              if (status) saves.save([status]);
            }}
          >
            <Trans>Save</Trans>
          </Button>
        )
      ) : null}
      {(pendingLocalChange || status?.changes.some(({ path }) => !filePath || path === filePath)) &&
      (look !== "file" || Boolean(filePath)) ? (
        <PackageRevertAction
          action={discard}
          label={filePath ? t`Discard changes to ${filePath}` : t`Discard changes in ${label}`}
        />
      ) : null}
      {look !== "overview" ? (
        <PackageActionReceipts projectId={projectId} pkg={pkg} save={{ pkg, status, surface }} />
      ) : null}
    </span>
  );
}

export function AgentFileSave({
  projectId,
  scheme,
  path,
  before,
}: {
  projectId: string;
  scheme: ProjectContextTreeScheme;
  path: string;
  before?: ReactNode;
}) {
  const at = agentsLocationOf(sourceAddress(scheme, path));
  const files = useAgentFiles(at ? projectId : "");
  if (!at) return null;
  const pkg = { level: at.level, folder: packageFolderOf(at.path) };
  return (
    <PackageSave
      projectId={projectId}
      pkg={pkg}
      status={statusOf(files?.packages, pkg)}
      look="file"
      before={before}
    />
  );
}
