import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type AgentPackageStatus, agentsLocationOf } from "@meridian/contracts/agents";
import { type ProjectContextTreeScheme, sourceAddress } from "@meridian/contracts/protocol";
import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { type AgentActionSurface, useAgentCommands } from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { LabelNote } from "@/components/ui/marks";
import { cn } from "@/lib/utils";
import { PackageActionReceipts } from "./PackageActionReceipts";
import { PackageChanges } from "./PackageChanges";
import { PackageRevertAction, usePackageReverts } from "./PackageRevertAction";
import { type PackageRef, packageFolderOf, packageLabel, statusOf } from "./package-reference";

export function PackageSave({
  projectId,
  pkg,
  status,
  look = "package",
  before,
  filePath,
  documentId,
  inToolbar = false,
  surface,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus | undefined;
  look?: "package" | "file" | "overview";
  before?: ReactNode;
  filePath?: string;
  documentId?: string;
  inToolbar?: boolean;
  surface: AgentActionSurface;
}) {
  const saves = useAgentCommands(projectId, surface, documentId);
  const record = saves.record("agent_save", pkg);
  const reverts = usePackageReverts(projectId, surface, documentId);
  const discard = reverts(pkg, "saved", filePath ? [filePath] : undefined);
  const label = packageLabel(pkg);
  const compact = look === "package";
  const changes = status?.changes.filter(({ path }) => !filePath || path === filePath) ?? [];
  const unsaved =
    status &&
    (filePath
      ? changes.length > 0 ||
        status.findings.some(
          ({ file, severity }) => severity === "error" && pkg.folder + file === filePath,
        )
      : status.state !== "saved");
  const canSave = unsaved && record?.state !== "sending";
  const canDiscard = changes.length > 0;
  return (
    <span
      className={cn(
        inToolbar
          ? "inline-flex shrink-0 flex-nowrap items-center gap-1"
          : cn("flex min-w-0 max-w-full items-center gap-x-1", !compact && "flex-wrap"),
      )}
      data-package-save
    >
      {before}
      {unsaved ? (
        status.changes.length ? (
          <PackageChanges
            projectId={projectId}
            pkg={pkg}
            status={status}
            word={look === "file" ? <Trans>Unsaved</Trans> : undefined}
            showLabel={look === "overview"}
            revertSurface={look !== "file" ? surface : undefined}
          />
        ) : (
          <LabelNote className="shrink-0 px-1">
            <Trans>Unsaved</Trans>
          </LabelNote>
        )
      ) : null}
      {record?.state === "sending" ? (
        <span
          role="status"
          className="shrink-0 whitespace-nowrap px-1 text-muted-foreground text-xs"
        >
          <Trans>Saving…</Trans>
        </span>
      ) : null}
      {canSave || canDiscard ? (
        <span className="inline-flex shrink-0 items-center gap-1">
          {canSave ? (
            <Button
              type="button"
              variant="quiet"
              size="xs"
              aria-label={filePath ? t`Save this file` : t`Save package: ${label}`}
              className="text-jade-text"
              onClick={(event) => {
                event.stopPropagation();
                void saves.submit("agent_save", pkg, {
                  level: pkg.level,
                  folder: pkg.folder,
                  path: filePath,
                });
              }}
            >
              {compact ? (
                <Trans>Save</Trans>
              ) : filePath ? (
                inToolbar ? (
                  <>
                    <span className="hidden @xl:inline">
                      <Trans>Save file</Trans>
                    </span>
                    <span className="@xl:hidden">
                      <Trans>Save</Trans>
                    </span>
                  </>
                ) : (
                  <Trans>Save file</Trans>
                )
              ) : (
                <Trans>Save package</Trans>
              )}
            </Button>
          ) : null}
          {canDiscard ? (
            inToolbar && filePath ? (
              <>
                <span className="hidden @xl:inline-flex">
                  <PackageRevertAction
                    action={discard}
                    label={t`Discard file edits`}
                    word={t`Discard file edits`}
                  />
                </span>
                <span className="inline-flex @xl:hidden">
                  <IconButton
                    type="button"
                    size="xs"
                    variant="quiet"
                    label={t`Discard file edits`}
                    disabled={discard.pending}
                    onClick={(event) => {
                      event.stopPropagation();
                      discard.apply();
                    }}
                  >
                    <RotateCcw aria-hidden />
                  </IconButton>
                </span>
              </>
            ) : (
              <PackageRevertAction
                action={discard}
                label={filePath ? t`Discard file edits` : t`Discard package edits: ${label}`}
                word={filePath ? t`Discard file edits` : t`Discard`}
              />
            )
          ) : null}
        </span>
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
  const surface = `changes:${at.path}` as const;
  return (
    <>
      <PackageSave
        surface={surface}
        projectId={projectId}
        pkg={pkg}
        status={statusOf(files?.packages, pkg)}
        look="file"
        filePath={at.path}
        before={before}
      />
      <PackageActionReceipts projectId={projectId} pkg={pkg} surface={surface} />
    </>
  );
}
