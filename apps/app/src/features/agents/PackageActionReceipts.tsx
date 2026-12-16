import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentsLevel,
  importPackageResponseSchema,
  revertPackageResponseSchema,
  type SaveOutcome,
  saveOutcomeSchema,
  undoAgentPackageResponseSchema,
} from "@meridian/contracts/agents";
import { Info } from "lucide-react";
import { useAccountId } from "@/client/account/account-context";
import {
  type AgentActionSurface,
  type AgentCommand,
  type AgentUndoneAction,
  canUndo,
  sameAgentPackage,
  useAgentCommands,
} from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { ActionNotice } from "@/components/app/ActionNotice";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { scopeLabelOf } from "./agents-flat-list";
import { closeAgentsManager, type ImportedPackage } from "./agents-manager-store";
import { type PackageRef, packageLabel } from "./package-reference";
import { FileLink, FileList } from "./ResultLists";
import { notSavedCount, SaveResult } from "./SaveResult";
import { UpdateResult } from "./UpdateResult";

type OpenFile = (level: AgentsLevel, path: string) => void;
type CompareFile = (pkg: PackageRef, path: string) => void;

function saveResult(record: AgentCommand) {
  return saveOutcomeSchema
    .optional()
    .parse((record.outcome?.result as { outcomes?: unknown[] })?.outcomes?.[0]);
}

function undoSentence(record: AgentCommand, fallbackAction?: AgentUndoneAction) {
  const { changed, kept } = undoAgentPackageResponseSchema.parse(record.outcome?.result);
  if (!changed) {
    return kept ? t`Nothing undone. Edits you made after it are kept.` : t`Nothing to undo`;
  }
  const action = record.body.undoes ?? fallbackAction;
  if (kept) {
    switch (action) {
      case "save":
        return t`Undid save. Edits you made after it are kept.`;
      case "import":
        return t`Undid import. Edits you made after it are kept.`;
      case "update":
        return t`Undid update. Edits you made after it are kept.`;
      case "discard":
        return t`Undid discard. Edits you made after it are kept.`;
      case "restore":
        return t`Undid restore. Edits you made after it are kept.`;
      default:
        return t`Undone. Edits you made after it are kept.`;
    }
  }
  switch (action) {
    case "save":
      return t`Undid save`;
    case "import":
      return t`Undid import`;
    case "update":
      return t`Undid update`;
    case "discard":
      return t`Undid discard`;
    case "restore":
      return t`Undid restore`;
    default:
      return t`Undone`;
  }
}

function failureOf(record: AgentCommand, packageName: string) {
  switch (record.kind) {
    case "agent_undo":
      return t`Couldn't undo changes to ${packageName}. Try again.`;
    case "agent_save":
      return t`Couldn't save ${packageName}. Try again.`;
    case "agent_update":
      return t`Couldn't update ${packageName}. Try again.`;
    case "agent_import":
      return t`Couldn't import ${packageName}. Try again.`;
    case "agent_revert":
      return (record as AgentCommand<"agent_revert">).body.request.to === "saved"
        ? t`Couldn't discard edits to ${packageName}. Try again.`
        : t`Couldn't restore the original for ${packageName}. Try again.`;
  }
}

function revertName(record: AgentCommand) {
  const reverted = revertPackageResponseSchema.parse(record.outcome?.result).reverted;
  const kept = reverted.filter(({ outcome }) => outcome === "kept").length;
  if (!reverted.some(({ outcome }) => outcome === "reverted"))
    return kept ? plural(kept, { one: "# file kept", other: "# files kept" }) : t`No changes`;
  return (record as AgentCommand<"agent_revert">).body.request.to === "saved"
    ? t`Discarded`
    : t`Restored the original`;
}

export function PackageActionReceipts({
  projectId,
  surface,
  pkg,
  onOpenFile,
  onCompareFile,
  className,
  itemClassName,
}: {
  projectId: string;
  surface: Exclude<AgentActionSurface, "chat">;
  pkg?: PackageRef;
  onOpenFile?: OpenFile;
  onCompareFile?: CompareFile;
  className?: string;
  itemClassName?: string;
}) {
  const actions = useAgentCommands(projectId, surface);
  const heads = useAgentFiles(projectId)?.actionHeads;
  const { canEditSpace } = useSpaceRole(projectId);
  const latest = new Map<string, AgentCommand>();
  for (const record of actions.records) latest.set(record.lanes[0], record);
  const receipts = [...latest.values()].reverse().filter((record) => {
    const { ref } = record.body;
    return (
      record.body.surface === surface &&
      (!pkg || sameAgentPackage(pkg, ref)) &&
      (ref.level !== "project" || canEditSpace) &&
      (record.state !== "sending" || record.kind === "agent_undo") &&
      (record.kind === "agent_undo" ||
        record.state !== "done" ||
        !record.observed ||
        heads?.some((head) => head.commandId === record.sendId && sameAgentPackage(head, ref))) &&
      (record.kind !== "agent_import" || record.state !== "never")
    );
  });
  if (!receipts.length) return null;
  return (
    <div className={className}>
      {receipts.map((record) => {
        const { ref } = record.body;
        const packageName = record.body.title ?? packageLabel(ref);
        const target = !pkg ? packageName : null;
        const saved =
          record.kind === "agent_save" && record.state === "done" ? saveResult(record) : undefined;
        const update =
          record.state === "done" &&
          (record.kind === "agent_import" || record.kind === "agent_update")
            ? importPackageResponseSchema.parse(record.outcome?.result)
            : undefined;
        const canRestore = canUndo(record);
        const failure = record.state === "never" ? failureOf(record, packageName) : undefined;
        const pending = record.state === "sending";
        const sentence =
          failure ??
          (pending
            ? t`Undoing…`
            : record.kind === "agent_undo"
              ? undoSentence(record)
              : record.kind === "agent_revert"
                ? revertName(record)
                : record.kind === "agent_save"
                  ? saved?.outcome === "saved"
                    ? t`Saved`
                    : saved?.outcome === "unchanged" && !notSavedCount(saved)
                      ? t`No changes to save`
                      : t`Not saved`
                  : update?.ok
                    ? update.status === "imported"
                      ? t`Imported`
                      : update.status === "updated"
                        ? t`Updated`
                        : t`Up to date`
                    : t`No changes`);
        const detail = saved ? (
          <div className="max-h-80 overflow-y-auto">
            <SaveResult
              outcome={saved}
              projectId={projectId}
              onOpen={
                surface === "manager" || surface === "package"
                  ? () => closeAgentsManager(projectId)
                  : undefined
              }
            />
          </div>
        ) : update?.ok && onOpenFile ? (
          update.status === "imported" ? (
            <ImportDetails
              packages={update.packages}
              projectId={projectId}
              onOpenFile={onOpenFile}
            />
          ) : update.status === "updated" && onCompareFile ? (
            <UpdateResult
              packages={update.packages}
              level={ref.level}
              onOpenFile={(path) => onOpenFile(ref.level, path)}
              onCompareFile={(folder, path) => onCompareFile({ ...ref, folder }, path)}
            />
          ) : null
        ) : null;
        const dependencies =
          update?.ok && update.status === "updated"
            ? update.packages.filter(({ folder }) => folder !== update.folder)
            : [];
        const dismiss = () => actions.dismiss(record.id);
        return (
          <div
            key={record.lanes[0]}
            data-agent-receipt={surface}
            className={cn(itemClassName, itemClassName && dependencies.length > 0 && "rounded-2xl")}
          >
            <ActionNotice
              name={target}
              sentence={target ? (name) => t`${sentence}: ${name}` : sentence}
              action={
                canRestore
                  ? { label: <Trans>Undo</Trans>, onClick: () => actions.undo(record) }
                  : undefined
              }
              failure={
                failure
                  ? {
                      message: failure,
                      onRetry: () => actions.retry(record.id),
                      onDismiss: dismiss,
                    }
                  : null
              }
              onDismiss={pending ? undefined : dismiss}
            >
              {detail ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <IconButton label={t`Details`} className="shrink-0">
                      <Info aria-hidden />
                    </IconButton>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="z-[60] w-96 max-w-[calc(100vw-1rem)] p-2.5"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {detail}
                  </PopoverContent>
                </Popover>
              ) : null}
            </ActionNotice>
            {dependencies.length > 0 ? (
              <ul
                className="flex flex-wrap gap-x-4 gap-y-0.5 px-2 pb-2 text-xs text-muted-foreground"
                aria-label={t`Related package changes`}
              >
                {dependencies.map(({ folder, change }) => {
                  const name = packageLabel({ ...ref, folder });
                  return (
                    <li key={folder} className="wrap-anywhere">
                      {change === "added"
                        ? t`Also added ${name} (needed by ${packageName})`
                        : change === "removed"
                          ? t`Removed ${name} (no longer needed)`
                          : t`Updated ${name}`}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function PublishedPackageReceipt({
  projectId,
  outcome,
}: {
  projectId: string;
  outcome: SaveOutcome;
}) {
  const heads = useAgentFiles(projectId)?.actionHeads;
  const accountId = useAccountId();
  const { canEditSpace } = useSpaceRole(projectId);
  const actions = useAgentCommands(projectId, "chat");
  const commandId = outcome.undo?.commandId;
  if (
    !commandId ||
    outcome.undo?.actorId !== accountId ||
    (outcome.level === "project" && !canEditSpace)
  )
    return null;
  const latest = actions.records.findLast((record) => sameAgentPackage(record.body.ref, outcome));
  const undo =
    latest?.kind === "agent_undo" &&
    (latest as AgentCommand<"agent_undo">).body.request.commandId === commandId
      ? latest
      : undefined;
  if (undo?.state === "never")
    return (
      <ActionNotice
        sentence=""
        failure={{
          message: t`Couldn't undo save for ${packageLabel(outcome)}. Try again.`,
          onRetry: () => actions.retry(undo.id),
          onDismiss: () => actions.dismiss(undo.id),
        }}
      />
    );
  if (undo?.state === "done") return <ActionNotice sentence={undoSentence(undo, "save")} />;
  if (undo?.state === "sending") return <ActionNotice sentence={t`Undoing…`} />;
  if (
    !heads?.some((head) => head.commandId === commandId && sameAgentPackage(head, outcome)) ||
    latest?.state === "sending"
  )
    return null;
  return (
    <ActionNotice
      sentence=""
      className="justify-end"
      action={{
        label: <Trans>Undo</Trans>,
        ariaLabel: t`Undo save in ${scopeLabelOf(outcome.level)}`,
        onClick: () => void actions.submit("agent_undo", outcome, { commandId }),
      }}
    />
  );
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
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto p-1 text-xs">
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
            className="flex flex-col gap-1 border-t border-border-subtle pt-2 first:border-t-0 first:pt-0"
          >
            <h3 className="wrap-anywhere font-medium text-foreground">{label}</h3>
            {textOnly && textFiles ? (
              <>
                <p className="text-muted-foreground">
                  {t`No Agents or skills found. Added the files as documents in ${label}.`}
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
                      <li key={file} className="flex min-w-0">
                        <FileLink
                          label={file}
                          level={entry.outcome.level}
                          onOpen={
                            projectId ? () => onOpenFile(entry.outcome.level, path) : undefined
                          }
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
