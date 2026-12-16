import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentsLevel,
  importPackageResponseSchema,
  revertPackageResponseSchema,
  type SaveOutcome,
  saveOutcomeSchema,
  undoAgentPackageResponseSchema,
  updateImportResponseSchema,
} from "@meridian/contracts/agents";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { useAccountId } from "@/client/account/account-context";
import {
  type AgentCommand,
  canUndo,
  sameAgentPackage,
  useAgentCommands,
} from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";
import { scopeLabelOf } from "./agents-flat-list";

import {
  closeAgentsManager,
  firstImportedFile,
  type ImportedPackage,
} from "./agents-manager-store";
import { FindingsChip } from "./FindingsChip";
import { type PackageRef, packageLabel, statusOf } from "./package-reference";
import { FileLink, FileList } from "./ResultLists";
import { SaveResult } from "./SaveResult";
import { UpdateResult } from "./UpdateResult";

type OpenFile = (level: AgentsLevel, path: string) => void;
type CompareFile = (pkg: PackageRef, path: string) => void;

function nameOf(record: AgentCommand) {
  switch (record.kind) {
    case "agent_save":
      return t`Saved`;
    case "agent_import":
      return t`Imported`;
    case "agent_update":
      return t`Updated`;
    case "agent_revert":
      return (record as AgentCommand<"agent_revert">).body.request.to === "saved"
        ? t`Discarded`
        : t`Took upstream's`;
    default:
      return t`Undone`;
  }
}

export function PackageActionReceipts({
  projectId,
  pkg,
  except,
  canEditSpace = true,
  onOpenFile,
  onCompareFile,
}: {
  projectId: string;
  pkg?: PackageRef;
  except?: PackageRef;
  canEditSpace?: boolean;
  onOpenFile?: OpenFile;
  onCompareFile?: CompareFile;
}) {
  const actions = useAgentCommands(projectId, "package-actions");
  const { records } = actions;
  const undoTargets = new Set(
    records.flatMap((record) =>
      record.kind === "agent_undo"
        ? [(record as AgentCommand<"agent_undo">).body.request.commandId]
        : [],
    ),
  );
  const packages = useAgentFiles(projectId)?.packages;
  const record = records.findLast((record) => {
    const { ref } = record.body;
    if (record.kind === "agent_undo" || (pkg && !sameAgentPackage(pkg, ref))) return false;
    if (ref.level === "project" && !canEditSpace) return false;
    if (record.state === "never")
      return record.kind === "agent_save" || record.kind === "agent_revert";
    if (record.state !== "done") return false;
    if (record.kind === "agent_save") {
      const saved = saveOutcomeSchema
        .optional()
        .parse((record.outcome?.result as { outcomes?: unknown[] })?.outcomes?.[0]);
      if (!saved) return false;
      return (
        undoTargets.has(record.sendId) ||
        !record.observed ||
        !saved.saveId ||
        statusOf(packages, ref)?.saveId === saved.saveId
      );
    }
    return (
      canUndo(record) ||
      record.kind === "agent_revert" ||
      (record.kind === "agent_import" &&
        (record.outcome?.result as { status?: string })?.status !== "up-to-date")
    );
  });
  if (!record) return null;
  const { ref } = record.body;
  if (except && sameAgentPackage(except, ref)) return null;
  const target = record.body.title ?? packageLabel(ref);
  const revert =
    record.kind === "agent_revert" && record.state === "done"
      ? revertPackageResponseSchema.parse(record.outcome?.result)
      : undefined;
  const refused = revert?.reverted.filter(({ outcome }) => outcome === "kept").length ?? 0;

  let label = nameOf(record);
  if (record.kind === "agent_save" && record.state === "done" && !canUndo(record))
    label = t`Not saved`;
  if (
    record.kind === "agent_import" &&
    (record.outcome?.result as { status?: string })?.status === "updated"
  )
    label = t`Updated`;
  if (refused) label = plural(refused, { one: "# file kept", other: "# files kept" });
  let failed: string | undefined;
  if (record.state === "never") {
    failed =
      record.kind === "agent_save"
        ? t`Couldn't save`
        : (record as AgentCommand<"agent_revert">).body.request.to === "saved"
          ? t`Couldn't discard`
          : t`Couldn't take upstream's version`;
  }
  return (
    <PackageReceipt
      projectId={projectId}
      commandId={record.sendId}
      journalId={record.id}
      pkg={ref}
      target={target}
      label={label}
      showTarget={!pkg || Boolean(onOpenFile)}
      originalFailure={failed}
      undoable={canUndo(record)}
      detail={detailsOf(record, projectId, onOpenFile, onCompareFile)}
      manager={Boolean(onOpenFile)}
    />
  );
}

export function PublishedPackageReceipt({
  projectId,
  outcome,
}: {
  projectId: string;
  outcome: SaveOutcome;
}) {
  const status = statusOf(useAgentFiles(projectId)?.packages, outcome);
  const accountId = useAccountId();
  const { canEditSpace } = useSpaceRole(projectId);
  if (outcome.undo?.actorId !== accountId || (outcome.level === "project" && !canEditSpace))
    return null;
  return (
    <PackageReceipt
      projectId={projectId}
      commandId={outcome.undo.commandId}
      pkg={outcome}
      target={packageLabel(outcome)}
      label=""
      undoLabel={t`Undo save in ${scopeLabelOf(outcome.level)}`}
      undoable={Boolean(status && status.saveId === outcome.saveId)}
      showTarget={false}
    />
  );
}

function PackageReceipt({
  projectId,
  commandId,
  journalId,
  pkg,
  target,
  label,
  showTarget,
  originalFailure,
  undoable,
  undoLabel,
  detail,
  manager,
}: {
  projectId: string;
  commandId: string;
  journalId?: string;
  pkg: PackageRef;
  target: string;
  label: string;
  showTarget: boolean;
  originalFailure?: string;
  undoable: boolean;
  undoLabel?: string;
  detail?: ReactNode;
  manager?: boolean;
}) {
  const actions = useAgentCommands(projectId, "package-actions");
  const undo = actions.records.findLast(
    (item) =>
      item.kind === "agent_undo" &&
      (item as AgentCommand<"agent_undo">).body.request.commandId === commandId,
  );
  const undone = undo?.state === "done";
  const kept = undone && undoAgentPackageResponseSchema.parse(undo.outcome?.result).kept;
  const failure = undo?.state === "never" ? undo.id : originalFailure ? journalId : undefined;
  const pending = undo?.state === "sending";
  const sentence =
    undo?.state === "never"
      ? t`Couldn't undo`
      : (originalFailure ?? (undone ? (kept ? t`Undone. Kept later changes.` : t`Undone`) : label));
  if (!journalId && !undoable && !undo) return null;
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1 text-xs",
        manager && "border-b border-border-subtle px-3 py-1 @[40rem]/agents-manager:pr-10",
      )}
    >
      <span
        role="status"
        className="min-w-0 truncate text-muted-foreground"
        title={`${sentence}: ${target}`}
      >
        {sentence}
        {showTarget ? (
          <>
            {" "}
            <span className="font-medium text-foreground">{target}</span>
          </>
        ) : null}
      </span>
      {failure || pending || (!undo && undoable) ? (
        <Button
          type="button"
          size="xs"
          variant="quiet"
          className="shrink-0 whitespace-nowrap"
          disabled={pending}
          aria-label={!pending && !failure ? undoLabel : undefined}
          onClick={(event) => {
            event.stopPropagation();
            if (failure) actions.retry(failure);
            else void actions.submit("agent_undo", pkg, { commandId });
          }}
        >
          {pending ? <Trans>Undoing…</Trans> : failure ? <Trans>Retry</Trans> : <Trans>Undo</Trans>}
        </Button>
      ) : null}
      {!undone && detail ? (
        <FindingsChip tone="neutral" heading={label} word={<Trans>Details</Trans>}>
          {() => detail}
        </FindingsChip>
      ) : null}
      {journalId ? (
        <IconButton
          size="sm"
          className="shrink-0"
          label={t`Dismiss`}
          disabled={pending}
          onClick={(event) => {
            event.stopPropagation();
            actions.dismiss(journalId, undo ? [undo.id] : []);
          }}
        >
          <X aria-hidden />
        </IconButton>
      ) : null}
    </span>
  );
}

function detailsOf(
  record: AgentCommand,
  projectId: string,
  onOpenFile?: OpenFile,
  onCompareFile?: CompareFile,
): ReactNode {
  if (record.state !== "done") return null;
  const { ref } = record.body;
  if (record.kind === "agent_save") {
    const result = (record.outcome?.result as { outcomes?: unknown[] })?.outcomes?.[0];
    if (!result) return null;
    const outcome = saveOutcomeSchema.parse(result);
    return (
      <div className="max-h-80 overflow-y-auto">
        <SaveResult outcome={outcome} projectId={projectId} />
      </div>
    );
  }
  if (record.kind === "agent_import" && onOpenFile) {
    const result = importPackageResponseSchema.parse(record.outcome?.result);
    if (!result.ok) return null;
    if (result.updates?.length && onCompareFile)
      return (
        <UpdateResult
          packages={result.updates}
          onOpenFile={(path) => onOpenFile(ref.level, path)}
          onCompareFile={(folder, path) => onCompareFile({ ...ref, folder }, path)}
        />
      );
    if (!result.packages.length) return null;
    const open = firstImportedFile(result.packages);
    return (
      <>
        {open ? (
          <Button variant="quiet" size="xs" onClick={() => onOpenFile(open.level, open.path)}>
            <Trans>Open file</Trans>
          </Button>
        ) : null}
        <ImportDetails packages={result.packages} projectId={projectId} onOpenFile={onOpenFile} />
      </>
    );
  }
  if (record.kind === "agent_update" && onOpenFile && onCompareFile) {
    const result = updateImportResponseSchema.parse(record.outcome?.result);
    if (!result.ok || result.status !== "updated") return null;
    return (
      <UpdateResult
        packages={result.packages}
        onOpenFile={(path) => onOpenFile(ref.level, path)}
        onCompareFile={(folder, path) => onCompareFile({ ...ref, folder }, path)}
      />
    );
  }
  return null;
}

function ImportDetails({
  packages,
  projectId,
  onOpenFile,
}: {
  packages: readonly ImportedPackage[];
  projectId: string;
  onOpenFile: OpenFile;
}) {
  return (
    <div className="flex max-h-80 flex-col gap-1 overflow-y-auto p-2 text-xs">
      {packages.map((entry) => {
        const textFiles = entry.textFiles;
        const textOnly = Boolean(textFiles?.length);
        const label = packageLabel(entry.outcome);
        const outcome = {
          ...entry.outcome,
          findings: entry.outcome.findings.filter(({ code }) => code !== "flow.model-unoffered"),
        };
        const empty =
          !textOnly &&
          outcome.outcome === "unchanged" &&
          outcome.findings.length === 0 &&
          outcome.renamed.length === 0;
        return (
          <section
            key={`${entry.level}:${entry.folder}`}
            className="flex flex-col gap-1 border-t border-border-subtle pt-2"
          >
            <h3 className="wrap-anywhere font-medium text-foreground">{label}</h3>
            {textOnly && textFiles ? (
              <>
                <p className="text-muted-foreground">
                  {t`Imported as text. No Agents or skills to save yet.`}
                </p>
                <FileList
                  className="px-2 py-1"
                  summary={plural(textFiles.length, {
                    one: "# file imported",
                    other: "# files imported",
                  })}
                >
                  {textFiles.map((file) => {
                    const path = `${entry.outcome.folder}${file}`;
                    return (
                      <li key={file} className="wrap-anywhere">
                        <FileLink
                          label={path}
                          onOpen={
                            projectId ? () => onOpenFile(entry.outcome.level, path) : undefined
                          }
                          className="block break-words"
                        />
                      </li>
                    );
                  })}
                </FileList>
                <SaveResult
                  outcome={outcome}
                  projectId={projectId || null}
                  onOpen={() => closeAgentsManager(projectId)}
                />
              </>
            ) : empty ? (
              <p className="text-muted-foreground">
                <Trans>Already up to date.</Trans>
              </p>
            ) : (
              <SaveResult
                outcome={outcome}
                projectId={projectId || null}
                onOpen={() => closeAgentsManager(projectId)}
              />
            )}
          </section>
        );
      })}
    </div>
  );
}
