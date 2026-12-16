import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentPackageStatus } from "@meridian/contracts/agents";
import { agentsLocationOf } from "@meridian/contracts/agents";
import { type ProjectContextTreeScheme, sourceAddress } from "@meridian/contracts/protocol";
import type { ReactNode } from "react";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { RowWord } from "@/components/app/RowWord";
import { Button } from "@/components/ui/button";
import { LabelNote } from "@/components/ui/marks";
import { FindingsChip } from "./FindingsChip";
import { PackageChanges } from "./PackageChanges";
import { usePackageReverts } from "./package-revert";
import {
  type PackageRef,
  packageFolderOf,
  packageLabel,
  statusOf,
  usePackageSaves,
} from "./package-save";
import { notSavedCount, SaveResult, saveResultHeading } from "./SaveResult";
import { UndoSave } from "./UndoSave";

export function PackageSave({
  projectId,
  pkg,
  status,
  look = "package",
  before,
  onOpenFile,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus | undefined;
  look?: "package" | "file" | "overview";
  before?: ReactNode;
  onOpenFile?: () => void;
}) {
  const saves = usePackageSaves(projectId);
  const reverts = usePackageReverts(projectId);
  const word = saves.wordOf(pkg, status);
  const saveId = status?.undoable?.saveId;
  const label = packageLabel(pkg);
  const unsaved = status && status.state !== "saved";
  if (!unsaved && !word && !saveId) return null;
  const count = word?.kind === "answered" ? notSavedCount(word.outcome) : 0;
  const notSaved = count ? plural(count, { one: "# not saved", other: "# not saved" }) : null;
  const compact = Boolean(notSaved && look === "package");
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-1" data-package-save>
      {before}
      {unsaved && word?.kind !== "answered" ? (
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
      {word?.kind === "saving" ? (
        <span role="status" className="px-1 text-muted-foreground text-xs">
          <Trans>Saving…</Trans>
        </span>
      ) : null}
      {word?.kind === "answered" ? (
        <FindingsChip
          tone={count ? "destructive" : "neutral"}
          heading={saveResultHeading(word.outcome)}
          label={compact ? (notSaved ?? undefined) : undefined}
          word={
            compact ? (
              <span className="tabular-nums">{count}</span>
            ) : (
              (notSaved ?? (word.outcome.outcome === "saved" ? t`Saved` : t`No changes`))
            )
          }
        >
          {(close) => (
            <div className="max-h-[min(24rem,calc(100dvh-5rem))] overflow-y-auto">
              <SaveResult
                outcome={word.outcome}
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
      {(look === "file" || look === "overview") && word?.kind === "undone" ? (
        <RowWord tone="done" word={<Trans>Undone</Trans>} sentence={t`Undone`} />
      ) : null}
      {status && (unsaved || word?.kind === "unreached") ? (
        word?.kind === "unreached" ? (
          <RowWord
            tone="warning"
            word={<Trans>Retry</Trans>}
            label={t`Retry saving ${label}`}
            sentence={t`Couldn't save`}
            onAction={() => void saves.save([status])}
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
              void saves.save([status]);
            }}
          >
            <Trans>Save</Trans>
          </Button>
        )
      ) : null}
      {look !== "file" && status && status.changes.length > 0 ? (
        <Button
          type="button"
          variant="quiet"
          size="xs"
          aria-label={t`Discard changes in ${label}`}
          disabled={reverts.isPending(pkg)}
          onClick={(event) => {
            event.stopPropagation();
            void reverts.revert(pkg, "saved");
          }}
        >
          <Trans>Discard</Trans>
        </Button>
      ) : null}
      {saveId ? <UndoSave projectId={projectId} pkg={pkg} saveId={saveId} /> : null}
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
