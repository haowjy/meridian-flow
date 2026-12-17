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
  type AgentUndoneAction,
  sameAgentPackage,
  useAgentCommands,
  useChatSaveUndo,
} from "@/client/query/agent-commands";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { ACTION_NOTICE_PILL_CLASS, ActionNotice } from "@/components/app/ActionNotice";
import { Button } from "@/components/ui/button";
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
  const { canEditSpace } = useSpaceRole(projectId);
  const receipts = actions.receipts.toReversed().filter((record) => {
    const { ref } = record.body;
    return (
      surfaces.includes(record.body.surface as ReceiptSurface) &&
      (!pkg || sameAgentPackage(pkg, ref)) &&
      (ref.level !== "project" || canEditSpace) &&
      (record.state !== "sending" || record.kind === "agent_undo") &&
      (record.kind === "agent_undo" ||
        record.state !== "done" ||
        !record.observed ||
        actions.undoOffer(ref)?.kind === "command") &&
      (record.kind !== "agent_import" || record.state !== "never")
    );
  });
  const deleteReceipts = surfaces.includes("manager")
    ? actions.treeOffers.filter(
        ({ offer }) =>
          (!pkg || sameAgentPackage(pkg, offer.ref)) &&
          (offer.ref.level !== "project" || canEditSpace),
      )
    : [];
  const entries = [
    ...deleteReceipts.map(({ lane, offer }) => ({
      kind: "delete" as const,
      at: offer.since,
      key: `delete:${lane}:${offer.since}`,
      lane,
      offer,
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
    for (const { offer } of deleteReceipts) offer.dismissReceipt();
    for (const record of receipts) {
      if (record.id !== keepId && record.state !== "sending") actions.dismiss(record);
    }
  };
  return (
    <div className={className}>
      {shown.map((entry) => {
        if (entry.kind === "delete") {
          const { lane, offer } = entry;
          const dismiss = () => {
            offer.dismissReceipt();
            dismissAllOlder();
          };
          return (
            <div key={lane} data-agent-receipt={primarySurface} className={itemClassName}>
              <ActionNotice
                look={look}
                data-command-notice="deleted"
                name={offer.title}
                sentence={(name) => t`${name} deleted.`}
                action={{ label: <Trans>Undo</Trans>, onClick: offer.undo }}
                onDismiss={dismiss}
                autoDismiss={autoDismiss}
                autoDismissKey={entry.key}
              />
            </div>
          );
        }
        const { record } = entry;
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
        const canRestore = actions.undoOffer(ref)?.kind === "command";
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
          actions.dismiss(record);
          dismissAllOlder(record.id);
        };
        return (
          <CommandReceiptPill
            key={record.lanes[0]}
            surface={record.body.surface}
            look={look}
            itemClassName={itemClassName}
            packageName={packageName}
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

export function PackageUndo({ projectId, pkg }: { projectId: string; pkg: PackageRef }) {
  const actions = useAgentCommands(projectId, "package");
  const offer = actions.undoOffer(pkg);
  if (!offer) return null;
  return (
    <Button
      size="xs"
      variant="quiet"
      onClick={offer.kind === "tree" ? offer.undo : () => actions.undo(offer.record)}
    >
      <Trans>Undo</Trans>
    </Button>
  );
}

function CommandReceiptPill({
  surface,
  look,
  itemClassName,
  packageName,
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
  packageName: string;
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
                message: failure,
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
          aria-label={t`Related package changes`}
        >
          {dependencies.map(({ folder, change }) => {
            const name = packageLabel({ ...refPkg, folder });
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
}

export function PublishedPackageReceipt({
  projectId,
  outcome,
}: {
  projectId: string;
  outcome: SaveOutcome;
}) {
  const accountId = useAccountId();
  const { canEditSpace } = useSpaceRole(projectId);
  const actions = useAgentCommands(projectId, "chat");
  const commandId = outcome.undo?.commandId;
  const canEdit =
    outcome.undo?.actorId === accountId && (outcome.level !== "project" || canEditSpace);
  const undoable = useChatSaveUndo(commandId, canEdit);
  if (!commandId || !canEdit) return null;
  const undo = actions.records.findLast(
    (record) =>
      record.kind === "agent_undo" &&
      (record as AgentCommand<"agent_undo">).body.request.commandId === commandId,
  );
  if (undo?.state === "never")
    return (
      <ActionNotice
        sentence=""
        failure={{
          message: t`Couldn't undo save for ${packageLabel(outcome)}. Try again.`,
          onRetry: () => actions.retry(undo.id),
          onDismiss: () => actions.dismiss(undo),
        }}
      />
    );
  if (undo?.state === "done") return <ActionNotice sentence={undoSentence(undo, "save")} />;
  if (undo?.state === "sending") return <ActionNotice sentence={t`Undoing…`} />;
  if (!undoable) return null;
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
