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
import { type ReactNode, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import {
  type AgentActionSurface,
  type AgentCommand,
  canUndo,
  sameAgentPackage,
  useAgentCommands,
  usePackageDeleteReceipts,
} from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { ACTION_NOTICE_PILL_CLASS, ActionNotice } from "@/components/app/ActionNotice";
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

function undoSentence(record: AgentCommand) {
  const { changed, kept } = undoAgentPackageResponseSchema.parse(record.outcome?.result);
  if (!changed) return kept ? t`Kept later changes` : t`Nothing to undo`;
  return kept ? t`Undone. Later changes kept` : t`Undone`;
}

function failureOf(record: AgentCommand) {
  switch (record.kind) {
    case "agent_undo":
      return t`Couldn't undo`;
    case "agent_save":
      return t`Couldn't save`;
    case "agent_update":
      return t`Couldn't update`;
    case "agent_import":
      return t`Couldn't import`;
    case "agent_revert":
      return (record as AgentCommand<"agent_revert">).body.request.to === "saved"
        ? t`Couldn't discard`
        : t`Couldn't take upstream's version`;
  }
}

function revertName(record: AgentCommand) {
  const reverted = revertPackageResponseSchema.parse(record.outcome?.result).reverted;
  const kept = reverted.filter(({ outcome }) => outcome === "kept").length;
  if (!reverted.some(({ outcome }) => outcome === "reverted"))
    return kept ? plural(kept, { one: "# file kept", other: "# files kept" }) : t`No changes`;
  return (record as AgentCommand<"agent_revert">).body.request.to === "saved"
    ? t`Discarded`
    : t`Took upstream's version`;
}

type ReceiptSurface = Exclude<AgentActionSurface, "chat">;

export function PackageActionReceipts({
  projectId,
  surface,
  pkg,
  latestOnly = false,
  autoDismiss = false,
  look = "inline",
  onOpenFile,
  onCompareFile,
  className,
  itemClassName,
}: {
  projectId: string;
  surface: ReceiptSurface | readonly ReceiptSurface[];
  pkg?: PackageRef;
  latestOnly?: boolean;
  autoDismiss?: boolean;
  look?: "inline" | "pill";
  onOpenFile?: OpenFile;
  onCompareFile?: CompareFile;
  className?: string;
  itemClassName?: string;
}) {
  const surfaces: readonly ReceiptSurface[] = Array.isArray(surface) ? surface : [surface];
  const primarySurface = surfaces[0] ?? "manager";
  const actions = useAgentCommands(projectId, primarySurface);
  const allDeleteReceipts = usePackageDeleteReceipts(projectId);
  const heads = useAgentFiles(projectId)?.actionHeads;
  const { canEditSpace } = useSpaceRole(projectId);
  const latest = new Map<string, AgentCommand>();
  for (const record of actions.records) latest.set(record.lanes[0], record);
  const receipts = [...latest.values()].reverse().filter((record) => {
    const { ref } = record.body;
    return (
      surfaces.includes(record.body.surface as ReceiptSurface) &&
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
  const deleteReceipts = surfaces.includes("manager")
    ? allDeleteReceipts.filter(
        (receipt) =>
          (!pkg || sameAgentPackage(pkg, receipt.ref)) &&
          (receipt.ref.level !== "project" || canEditSpace),
      )
    : [];
  const entries = [
    ...deleteReceipts.map((receipt) => ({
      kind: "delete" as const,
      at: receipt.at,
      key: `delete:${receipt.lane}:${receipt.at}`,
      receipt,
    })),
    ...receipts.map((record) => ({
      kind: "command" as const,
      at: record.settledAt ?? record.since,
      key: `${record.id}:${record.state}`,
      record,
    })),
  ].sort((a, b) => b.at - a.at);
  const shown = latestOnly ? entries.slice(0, 1) : entries;
  if (!shown.length) return null;
  const dismissAllOlder = (keepId?: string) => {
    if (!latestOnly) return;
    for (const receipt of deleteReceipts) receipt.dismiss();
    for (const record of receipts) {
      if (record.id !== keepId && record.state !== "sending") actions.dismiss(record.id);
    }
  };
  return (
    <div className={className}>
      {shown.map((entry) => {
        if (entry.kind === "delete") {
          const { receipt } = entry;
          const dismiss = () => {
            receipt.dismiss();
            dismissAllOlder();
          };
          return (
            <div key={receipt.lane} data-agent-receipt={primarySurface} className={itemClassName}>
              <ActionNotice
                look={look}
                data-command-notice="deleted"
                name={receipt.name}
                sentence={(name) => t`${name} deleted.`}
                action={{ label: <Trans>Undo</Trans>, onClick: receipt.undo }}
                onDismiss={dismiss}
                autoDismiss={autoDismiss}
                autoDismissKey={entry.key}
              />
            </div>
          );
        }
        const { record } = entry;
        const { ref } = record.body;
        const target = !pkg ? (record.body.title ?? packageLabel(ref)) : null;
        const saved =
          record.kind === "agent_save" && record.state === "done" ? saveResult(record) : undefined;
        const update =
          record.state === "done" &&
          (record.kind === "agent_import" || record.kind === "agent_update")
            ? importPackageResponseSchema.parse(record.outcome?.result)
            : undefined;
        const canRestore = canUndo(record);
        const failure = record.state === "never" ? failureOf(record) : undefined;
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
                record.body.surface === "manager" || record.body.surface === "package"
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
        const dismiss = () => {
          actions.dismiss(record.id);
          dismissAllOlder(record.id);
        };
        return (
          <CommandReceiptPill
            key={record.lanes[0]}
            surface={record.body.surface}
            look={look}
            itemClassName={itemClassName}
            target={target}
            sentence={sentence}
            canRestore={canRestore}
            failure={failure}
            pending={pending}
            autoDismiss={autoDismiss}
            autoDismissKey={entry.key}
            detail={detail}
            dependencies={dependencies}
            refPkg={ref}
            onUndo={() => actions.undo(record)}
            onRetry={() => actions.retry(record.id)}
            onDismiss={dismiss}
          />
        );
      })}
    </div>
  );
}

function CommandReceiptPill({
  surface,
  look,
  itemClassName,
  target,
  sentence,
  canRestore,
  failure,
  pending,
  autoDismiss,
  autoDismissKey,
  detail,
  dependencies,
  refPkg,
  onUndo,
  onRetry,
  onDismiss,
}: {
  surface: AgentActionSurface;
  look: "inline" | "pill";
  itemClassName?: string;
  target: string | null;
  sentence: string;
  canRestore: boolean;
  failure?: string;
  pending: boolean;
  autoDismiss: boolean;
  autoDismissKey: string;
  detail: ReactNode;
  dependencies: readonly { folder: string; change: "added" | "updated" | "removed" }[];
  refPkg: PackageRef;
  onUndo: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const hasDeps = dependencies.length > 0;
  return (
    <div
      data-agent-receipt={surface}
      className={cn(
        itemClassName,
        look === "pill" && hasDeps && cn(ACTION_NOTICE_PILL_CLASS, "rounded-2xl"),
      )}
    >
      <ActionNotice
        look={look === "pill" && !hasDeps ? "pill" : "inline"}
        className={look === "pill" && hasDeps ? "h-9 coarse:h-11 px-0" : undefined}
        name={target}
        sentence={target ? (name) => t`${sentence}: ${name}` : sentence}
        action={canRestore ? { label: <Trans>Undo</Trans>, onClick: onUndo } : undefined}
        failure={
          failure
            ? {
                message: target ? t`${failure}: ${target}` : failure,
                onRetry,
                onDismiss,
              }
            : null
        }
        onDismiss={pending ? undefined : onDismiss}
        autoDismiss={autoDismiss && !detailsOpen}
        autoDismissKey={autoDismissKey}
      >
        {detail ? (
          <Popover open={detailsOpen} onOpenChange={setDetailsOpen}>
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
          aria-label={t`Dependency changes`}
        >
          {dependencies.map(({ folder, change }) => {
            const name = packageLabel({ ...refPkg, folder });
            return (
              <li key={folder} className="wrap-anywhere">
                {change === "added"
                  ? t`Added dependency: ${name}`
                  : change === "removed"
                    ? t`Removed dependency: ${name}`
                    : t`Updated dependency: ${name}`}
              </li>
            );
          })}
        </ul>
      ) : null}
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
          message: t`Couldn't undo`,
          onRetry: () => actions.retry(undo.id),
          onDismiss: () => actions.dismiss(undo.id),
        }}
      />
    );
  if (undo?.state === "done") return <ActionNotice sentence={undoSentence(undo)} />;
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
