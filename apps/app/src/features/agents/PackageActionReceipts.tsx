import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentPackageStatus,
  type AgentsLevel,
  importPackageResponseSchema,
  revertPackageResponseSchema,
  undoImportResponseSchema,
  undoRevertResponseSchema,
} from "@meridian/contracts/agents";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import {
  type AgentCommand,
  sameAgentPackage,
  useAgentCommandRecords,
  useAgentCommands,
} from "@/client/query/agent-commands";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";
import {
  closeAgentsManager,
  firstImportedFile,
  type ImportedPackage,
} from "./agents-manager-store";
import { FindingsChip } from "./FindingsChip";
import { type PackageRef, packageLabel } from "./package-reference";
import { FileLink, FileList } from "./ResultLists";
import { SaveResult } from "./SaveResult";
import { UndoSave } from "./UndoSave";

type OpenFile = (level: AgentsLevel, path: string) => void;

export function PackageActionReceipts({
  projectId,
  pkg,
  currentPath,
  save,
  canEditSpace = true,
  onOpenFile,
}: {
  projectId: string;
  pkg?: PackageRef;
  currentPath?: string;
  save?: { pkg: PackageRef; status?: AgentPackageStatus; surface: string };
  canEditSpace?: boolean;
  onOpenFile?: OpenFile;
}) {
  const records = useAgentCommandRecords(projectId);
  const actions = useAgentCommands(projectId, "package-actions");
  const saves = useAgentCommands(projectId, save?.surface ?? "package-actions");
  const saveUndo = save && saves.record("agent_save_undo", save.pkg);
  const undoableSave = save?.status?.undoable;
  const saveId = undoableSave?.saveId ?? saveUndo?.body.request.saveId;
  const importsUndone = new Map<string, AgentCommand>();
  const revertsUndone = new Map<string, AgentCommand>();
  for (const record of records) {
    if (record.kind === "agent_import_undo")
      importsUndone.set((record as AgentCommand<"agent_import_undo">).body.request.undo, record);
    if (record.kind === "agent_revert_undo")
      revertsUndone.set(
        (record as AgentCommand<"agent_revert_undo">).body.request.revertCommandId,
        record,
      );
  }
  const receipts = records.flatMap((record) => {
    const at = record.settledAt ?? record.since;
    const { ref } = record.body;
    const writable = ref.level === "user" || canEditSpace;
    if (pkg && !sameAgentPackage(pkg, ref)) return [];
    const dismiss = (undo?: AgentCommand) => () =>
      actions.dismiss(record.id, undo ? [undo.id] : []);
    if (record.kind === "agent_import" && record.state === "done" && !pkg) {
      const result = importPackageResponseSchema.parse(record.outcome?.result);
      if (!result.ok) return [];
      const undo = result.undo ? importsUndone.get(result.undo) : undefined;
      const answer = undoImportResponseSchema.safeParse(undo?.outcome?.result);
      const undone = undo?.state === "done" && answer.success && answer.data.ok;
      const late = answer.success && !answer.data.ok && answer.data.error.code === "later-save";
      const failure = undo?.state === "never" && !late;
      const title = record.body.title ?? packageLabel(ref);
      const label = undone
        ? answer.data.ok && answer.data.keptEdits
          ? t`Import undone. Your edits were kept.`
          : t`Import undone`
        : late
          ? t`Imported ${title}. A later Save is in use.`
          : t`Imported ${title}`;
      const open = !undone && onOpenFile && firstImportedFile(result.packages);
      return [
        {
          at,
          node: (
            <Receipt
              key={record.id}
              label={failure ? t`Couldn't undo` : label}
              pending={undo?.state === "sending"}
              retry={failure ? () => actions.retry(undo.id) : undefined}
              undo={
                writable && result.undo && !undo
                  ? () =>
                      void actions.submit("agent_import_undo", ref, { undo: result.undo as string })
                  : undefined
              }
              dismiss={dismiss(undo)}
            >
              {open ? (
                <Button
                  type="button"
                  size="xs"
                  variant="quiet"
                  onClick={() => onOpenFile?.(open.level, open.path)}
                >
                  <Trans>Open</Trans>
                </Button>
              ) : null}
              {!undone && result.packages.length && onOpenFile ? (
                <FindingsChip tone="neutral" heading={label} word={<Trans>Details</Trans>}>
                  {() => (
                    <ImportDetails
                      packages={result.packages}
                      projectId={projectId}
                      onOpenFile={onOpenFile}
                    />
                  )}
                </FindingsChip>
              ) : null}
            </Receipt>
          ),
        },
      ];
    }
    if (record.kind !== "agent_revert" || record.state === "sending") return [];
    const request = (record as AgentCommand<"agent_revert">).body.request;
    const undo = revertsUndone.get(record.sendId);
    const reverted =
      record.state === "done"
        ? revertPackageResponseSchema.parse(record.outcome?.result)
        : undefined;
    const undone =
      undo?.state === "done" ? undoRevertResponseSchema.parse(undo.outcome?.result) : undefined;
    const kept =
      undone?.kept.length ??
      reverted?.reverted.filter((entry) => entry.outcome === "kept").length ??
      0;
    const target =
      request.paths?.length === 1
        ? request.paths[0] === currentPath
          ? undefined
          : request.paths[0].split("/").at(-1)
        : packageLabel(ref);
    const failure = undo?.state === "never" ? undo : record.state === "never" ? record : undefined;
    const label = failure
      ? failure === undo
        ? t`Couldn't undo`
        : request.to === "saved"
          ? t`Couldn't discard`
          : t`Couldn't take upstream's version`
      : kept
        ? plural(kept, { one: "# file kept", other: "# files kept" })
        : undone
          ? t`Undone`
          : request.to === "saved"
            ? t`Changes discarded`
            : t`Upstream version taken`;
    return [
      {
        at,
        node: (
          <Receipt
            key={record.id}
            label={label}
            target={target}
            pending={undo?.state === "sending"}
            retry={writable && failure ? () => actions.retry(failure.id) : undefined}
            undo={
              writable && reverted?.undoable && !undo
                ? () =>
                    void actions.submit("agent_revert_undo", ref, {
                      revertCommandId: record.sendId,
                    })
                : undefined
            }
            dismiss={dismiss(undo)}
          />
        ),
      },
    ];
  });
  if (save && saveId) {
    receipts.push({
      at:
        saveUndo?.settledAt ??
        (undoableSave ? Date.parse(undoableSave.at) : (saveUndo?.since ?? 0)),
      node: (
        <UndoSave
          key={saveId}
          projectId={projectId}
          pkg={save.pkg}
          saveId={saveId}
          surface={save.surface}
        />
      ),
    });
  }
  receipts.sort((a, b) => b.at - a.at);
  if (!receipts.length) return null;
  const [latest, ...earlier] = receipts;
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1",
        !pkg && "shrink-0 border-b border-border-subtle px-3 py-1 @[40rem]/agents-manager:pr-10",
      )}
    >
      {latest.node}
      {earlier.length ? (
        <FindingsChip
          tone="neutral"
          word={<Trans>Earlier actions</Trans>}
          heading={t`Earlier package actions`}
        >
          {() => (
            <span className="flex max-h-64 flex-col divide-y divide-border-subtle overflow-y-auto">
              {earlier.map(({ node }) => node)}
            </span>
          )}
        </FindingsChip>
      ) : null}
    </span>
  );
}

function Receipt({
  label,
  target,
  pending,
  undo,
  retry,
  dismiss,
  children,
}: {
  label: string;
  target?: string;
  pending?: boolean;
  undo?: () => void;
  retry?: () => void;
  dismiss: () => void;
  children?: ReactNode;
}) {
  const act = retry ?? undo;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5 px-1 py-0.5 text-xs">
      <span
        role="status"
        title={target ? `${target}: ${label}` : label}
        className="min-w-0 wrap-anywhere text-muted-foreground"
      >
        {target ? (
          <>
            <span className="font-medium text-foreground">{target}</span>{" "}
          </>
        ) : null}
        {label}
      </span>
      {act || pending ? (
        <Button
          type="button"
          size="xs"
          variant="quiet"
          disabled={pending}
          onClick={(event) => {
            event.stopPropagation();
            act?.();
          }}
        >
          {pending ? <Trans>Undoing…</Trans> : retry ? <Trans>Retry</Trans> : <Trans>Undo</Trans>}
        </Button>
      ) : null}
      {children}
      {!pending ? (
        <IconButton
          size="sm"
          label={t`Dismiss`}
          onClick={(event) => {
            event.stopPropagation();
            dismiss();
          }}
        >
          <X aria-hidden />
        </IconButton>
      ) : null}
    </span>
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
