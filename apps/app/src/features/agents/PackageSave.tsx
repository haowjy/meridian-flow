import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type AgentPackageStatus, agentsLocationOf } from "@meridian/contracts/agents";
import { type ProjectContextTreeScheme, sourceAddress } from "@meridian/contracts/protocol";
import type { ReactNode } from "react";
import { useAgentCommands } from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { Button } from "@/components/ui/button";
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
  wrap = false,
  surface: atSurface,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus | undefined;
  look?: "package" | "file" | "overview";
  before?: ReactNode;
  filePath?: string;
  documentId?: string;
  wrap?: boolean;
  surface?: string;
}) {
  const surface = atSurface ?? (filePath ? `file:${filePath}` : look);
  const saves = useAgentCommands(projectId, surface, documentId);
  const record = saves.record("agent_save", pkg);
  const reverts = usePackageReverts(projectId, surface, documentId);
  const discard = reverts(pkg, "saved", filePath ? [filePath] : undefined);
  const label = packageLabel(pkg);
  const changes = status?.changes.filter(({ path }) => !filePath || path === filePath) ?? [];
  const unsaved =
    status &&
    (filePath
      ? changes.length > 0 ||
        status.findings.some(
          ({ file, severity }) => severity === "error" && pkg.folder + file === filePath,
        )
      : status.state !== "saved");
  return (
    <span
      className={cn(wrap ? "contents" : "flex min-w-0 max-w-full flex-wrap items-center gap-x-1")}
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
      {unsaved && record?.state !== "sending" ? (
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
          {filePath ? <Trans>Save file</Trans> : <Trans>Save package</Trans>}
        </Button>
      ) : null}
      {status?.changes.some(({ path }) => !filePath || path === filePath) &&
      (look !== "file" || Boolean(filePath)) ? (
        <PackageRevertAction
          action={discard}
          word={filePath ? t`Discard file edits` : t`Discard package edits`}
        />
      ) : null}
      {look === "file" ? <PackageActionReceipts projectId={projectId} pkg={pkg} /> : null}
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
      filePath={at.path}
      before={before}
    />
  );
}
