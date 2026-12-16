import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFileChange,
  type AgentFileStatus,
  type AgentFinding,
  type AgentPackageStatus,
  type AgentsLevel,
  undoUpdateResponseSchema,
  updateImportResponseSchema,
} from "@meridian/contracts/agents";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, Bot, ChevronRight, GitBranch, RefreshCw, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useAgentCommands } from "@/client/query/agent-commands";
import { RowWord } from "@/components/app/RowWord";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { scopeLabelOf } from "./agents-flat-list";
import {
  closeAgentsManager,
  compactSourceLabel,
  firstImportedFile,
  openAgentImport,
  type RecentImportReceipt,
  undoRecentImport,
} from "./agents-manager-store";
import { groupedFindings } from "./findings";
import { PackageChanges } from "./PackageChanges";
import { PackageRevertAction, usePackageReverts } from "./PackageRevertAction";
import { PackageSave } from "./PackageSave";
import {
  type PackageRef,
  packageImportOf,
  packageLabel,
  packageTitleOf,
} from "./package-reference";
import { ErrorGroups, FileLink, FileList, NoteGroups } from "./ResultLists";
import { SaveResult } from "./SaveResult";
import { type PackageUpdateState, UndoUpdate, UpdateResult } from "./UpdateResult";

export type DiffTarget = {
  pkg: PackageRef;
  change: AgentFileChange;
  compareWith: "saved" | "upstream";
};

export type PackageFiles = {
  agents: AgentFileStatus[];
  skills: AgentFileStatus[];
};

export type ItemMetaMap = Map<string, { name: string; description: string }>;

export function PaneScrollBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] pr-[calc(1rem+env(safe-area-inset-right))] @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-7",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function BuiltinOverviewPane({
  files,
  agentMetaByKey,
  skillMetaBySlug,
  onOpenBuiltin,
}: {
  files: PackageFiles;
  agentMetaByKey: ItemMetaMap;
  skillMetaBySlug: ItemMetaMap;
  onOpenBuiltin: (file: AgentFileStatus) => void;
}) {
  return (
    <PaneScrollBody>
      <header className="mb-6 flex items-start justify-between gap-4 @[40rem]/agents-manager:pr-8">
        <div className="min-w-0">
          <h2 className={role.sectionHeading}>
            <Trans>Flow</Trans>
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>
              <Trans>Built in</Trans>
            </span>
          </div>
        </div>
      </header>

      <div className="flex flex-col gap-6">
        <PackageItemsList
          agents={files.agents}
          skills={files.skills}
          agentMetaByKey={agentMetaByKey}
          skillMetaBySlug={skillMetaBySlug}
          onSelect={onOpenBuiltin}
        />
      </div>
    </PaneScrollBody>
  );
}

export function PackageOverviewPane({
  projectId,
  pkg,
  status,
  files,
  writable,
  recentImport,
  agentMetaByKey,
  skillMetaBySlug,
  onDismissRecentImport,
  onOpenFile,
  onOpenDiff,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus | undefined;
  files: PackageFiles;
  writable: boolean;
  recentImport: RecentImportReceipt | null;
  agentMetaByKey: ItemMetaMap;
  skillMetaBySlug: ItemMetaMap;
  onDismissRecentImport: () => void;
  onOpenFile: (level: AgentsLevel, path: string) => void;
  onOpenDiff: (target: DiffTarget) => void;
}) {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  const updates = useAgentCommands(projectId, "overview");
  const takeUpstream = usePackageReverts(projectId, "deleted-upstream");

  const title = pkg.folder ? packageTitleOf(pkg, status) : t`Custom Agents & skills`;
  const scopeLabel = scopeLabelOf(pkg.level);
  const importInfo = packageImportOf(status);
  const hasUnreadableImport =
    status?.findings.some((finding) => finding.code === "flow.import-record-unreadable") ?? false;
  const hasDuplicateImport =
    status?.findings.some((finding) => finding.code === "flow.import-duplicate") ?? false;
  const canUpdate =
    writable &&
    status?.state !== "removed" &&
    !hasDuplicateImport &&
    (Boolean(importInfo?.url) || hasUnreadableImport);
  const update = updates.record("agent_update", pkg);
  const undoUpdate = updates.record("agent_update_undo", pkg);
  const latest =
    update && undoUpdate
      ? update.seq > undoUpdate.seq
        ? update
        : undoUpdate
      : (update ?? undoUpdate);
  const outcome =
    latest?.state === "done"
      ? latest.kind === "agent_update"
        ? updateImportResponseSchema.parse(latest.outcome?.result)
        : undoUpdateResponseSchema.parse(latest.outcome?.result)
      : null;
  const updateState: PackageUpdateState | null =
    latest?.state === "sending"
      ? { kind: latest.kind === "agent_update" ? "updating" : "undoing" }
      : outcome?.ok
        ? "status" in outcome
          ? outcome.status === "updated"
            ? { kind: "updated", packages: outcome.packages }
            : { kind: "up-to-date" }
          : { kind: "undone", packages: outcome.packages }
        : null;
  const undoUpdateAction = () =>
    latest === undoUpdate && undoUpdate?.state === "never"
      ? updates.retry(undoUpdate.id)
      : void updates.submit("agent_update_undo", pkg, pkg);
  const undoableUpdate =
    writable &&
    (updateState?.kind === "updated" ||
      (updateState?.kind !== "updating" &&
        updateState?.kind !== "undone" &&
        updateState?.kind !== "undoing" &&
        Boolean(importInfo?.undoable)));

  const deletedUpstream = importInfo?.url ? importInfo.deleted : [];
  const { errors, missingDependencies, warnings } = groupedFindings(status?.findings ?? []);
  const errorCount = [...errors.values()].reduce((count, own) => count + own.length, 0);
  const warningCount = warnings.size + missingDependencies.length;
  const undo = recentImport?.undo;
  const firstRecentFile =
    recentImport && undo?.kind !== "undone" ? firstImportedFile(recentImport.packages) : null;

  return (
    <PaneScrollBody>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-3 @[40rem]/agents-manager:pr-8">
        <div className="w-full min-w-0 @[40rem]/agents-manager:w-auto @[40rem]/agents-manager:flex-1">
          <h2 className={cn(role.sectionHeading, "break-words")}>{title}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {importInfo?.url ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                <GitBranch aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{compactSourceLabel(importInfo.url)}</span>
              </span>
            ) : importInfo?.uploadName ? (
              <span className="wrap-anywhere">{importInfo.uploadName}</span>
            ) : null}
            {importInfo?.version ? (
              <span>{importInfo.version}</span>
            ) : importInfo?.url && importInfo.commit ? (
              <span className="font-mono text-muted-foreground/75">
                {importInfo.commit.slice(0, 7)}
              </span>
            ) : null}
            <span>{scopeLabel}</span>
            {importInfo && !importInfo.chosen && importInfo.requiredBy.length > 0 ? (
              <span>{t`Required by ${importInfo.requiredBy.join(", ")}`}</span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {writable ? (
            <PackageSave
              projectId={projectId}
              pkg={pkg}
              status={status}
              look="overview"
              onOpenFile={() => closeAgentsManager(projectId)}
            />
          ) : status && status.changes.length > 0 ? (
            <PackageChanges projectId={projectId} pkg={pkg} status={status} showLabel />
          ) : null}

          {latest === undoUpdate && undoUpdate?.state === "never" ? (
            <RowWord
              tone="warning"
              word={<Trans>Retry</Trans>}
              sentence={t`Couldn't undo`}
              onAction={undoUpdateAction}
            />
          ) : undoableUpdate && updateState?.kind !== "updated" ? (
            <UndoUpdate pkg={pkg} onUndo={undoUpdateAction} />
          ) : null}

          {latest === update && update?.state === "never" ? (
            <RowWord
              tone="warning"
              word={<Trans>Retry</Trans>}
              sentence={t`Couldn't update`}
              onAction={() => updates.retry(update.id)}
            />
          ) : canUpdate ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={updateState?.kind === "updating" || updateState?.kind === "undoing"}
              onClick={() => {
                if (hasUnreadableImport) {
                  onOpenFile(pkg.level, `${pkg.folder}import.toml`);
                  return;
                }
                void updates.submit("agent_update", pkg, pkg);
              }}
            >
              <RefreshCw
                aria-hidden
                className={cn("size-3.5", updateState?.kind === "updating" && "animate-spin")}
              />
              {updateState?.kind === "updating" ? <Trans>Updating…</Trans> : <Trans>Update</Trans>}
            </Button>
          ) : null}
        </div>
      </header>

      <div className="flex flex-col gap-5">
        {recentImport ? (
          <div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-ink-fill/50 px-3.5 py-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <p className="font-medium text-foreground">
                {undo?.kind === "undone" ? (
                  undo.keptEdits ? (
                    <Trans>Import undone. Your edits were kept.</Trans>
                  ) : (
                    <Trans>Import undone</Trans>
                  )
                ) : (
                  <Trans>Imported {recentImport.title}</Trans>
                )}
              </p>
              <div className="flex items-center gap-1">
                {firstRecentFile && projectId ? (
                  <Button
                    type="button"
                    variant="quiet"
                    size="xs"
                    onClick={() => onOpenFile(firstRecentFile.level, firstRecentFile.path)}
                  >
                    <Trans>Open</Trans>
                  </Button>
                ) : null}
                {writable &&
                (undo?.kind === "ready" || undo?.kind === "pending" || undo?.kind === "failed") ? (
                  <Button
                    type="button"
                    variant="quiet"
                    size="xs"
                    disabled={undo.kind === "pending"}
                    onClick={() => void undoRecentImport(projectId, queryClient, accountId)}
                  >
                    {undo.kind === "pending" ? (
                      <Trans>Undoing…</Trans>
                    ) : undo.kind === "failed" ? (
                      <Trans>Retry Undo</Trans>
                    ) : (
                      <Trans>Undo</Trans>
                    )}
                  </Button>
                ) : null}
                <IconButton size="sm" label={t`Dismiss`} onClick={onDismissRecentImport}>
                  <X aria-hidden />
                </IconButton>
              </div>
            </div>
            {undo?.kind === "failed" ? (
              <p role="alert" className="text-destructive">
                <Trans>Couldn't undo</Trans>
              </p>
            ) : null}
            {undo?.kind === "later-save" ? (
              <p role="status" className="text-muted-foreground">
                <Trans>A later Save is in use. This import can no longer be undone.</Trans>
              </p>
            ) : null}
            {undo?.kind !== "undone" &&
              recentImport.packages.map((entry) => {
                const textFiles = entry.textFiles;
                const textOnly = Boolean(textFiles?.length);
                const label = packageLabel(entry.outcome);
                const outcome = {
                  ...entry.outcome,
                  findings: entry.outcome.findings.filter(
                    ({ code }) => code !== "flow.model-unoffered",
                  ),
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
                                    projectId
                                      ? () => onOpenFile(entry.outcome.level, path)
                                      : undefined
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
        ) : null}

        {updateState ? (
          <UpdateResult
            pkg={pkg}
            state={updateState}
            undoable={undoableUpdate}
            onUndo={undoUpdateAction}
            onDismiss={() => latest && updates.dismiss(latest.id)}
            onOpenFile={(levelPath) => onOpenFile(pkg.level, levelPath)}
            onCompareFile={(folder, levelPath) =>
              onOpenDiff({
                pkg: { level: pkg.level, folder },
                change: { path: levelPath, change: "changed" },
                compareWith: "upstream",
              })
            }
          />
        ) : null}

        {deletedUpstream.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">
              <Trans>Deleted from this import</Trans>
            </h3>
            <ul className="flex max-h-40 flex-col overflow-y-auto rounded-lg border border-border-subtle bg-chrome p-1">
              {deletedUpstream.map((file) => {
                const levelPath = `${pkg.folder}${file}`;

                return (
                  <li
                    key={file}
                    className="flex items-center justify-between gap-2 px-2 py-1 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground line-through">
                      {file}
                    </span>
                    {writable ? (
                      <PackageRevertAction
                        available
                        action={takeUpstream(pkg, "upstream", [levelPath])}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {errorCount > 0 ? (
          <div className="flex flex-col gap-1.5 rounded-lg border border-destructive/30 bg-destructive-tint p-3 text-xs text-destructive">
            <p className="font-medium">
              {plural(errorCount, { one: "# error", other: "# errors" })}
            </p>
            <ErrorGroups
              errors={errors}
              label={(file) => file}
              open={(file) => onOpenFile(pkg.level, `${pkg.folder}${file}`)}
            />
          </div>
        ) : null}

        {warningCount > 0 ? (
          <CollapsiblePackageNotes
            key={`${pkg.level}|${pkg.folder}`}
            count={warningCount}
            missingDependencies={missingDependencies}
            warnings={warnings}
            onOpenFile={(file) => onOpenFile(pkg.level, `${pkg.folder}${file}`)}
            importDependency={
              writable ? (url) => openAgentImport(projectId, pkg.level, url) : undefined
            }
          />
        ) : null}

        {files.agents.length > 0 || files.skills.length > 0 ? (
          <PackageItemsList
            agents={files.agents}
            skills={files.skills}
            agentMetaByKey={agentMetaByKey}
            skillMetaBySlug={skillMetaBySlug}
            onSelect={(file) => {
              if (file.level !== "builtin") {
                onOpenFile(file.level, file.path);
              }
            }}
          />
        ) : status || !recentImport ? (
          <p className="text-sm text-muted-foreground">
            {status?.state === "removed" ? (
              <Trans>Removed. Save to stop using it.</Trans>
            ) : (
              <Trans>No Agents or skills in this package yet.</Trans>
            )}
          </p>
        ) : null}
      </div>
    </PaneScrollBody>
  );
}

function CollapsiblePackageNotes({
  count,
  missingDependencies,
  warnings,
  onOpenFile,
  importDependency,
}: {
  count: number;
  missingDependencies: AgentFinding[];
  warnings: Map<string, Set<string>>;
  onOpenFile: (file: string) => void;
  importDependency?: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-border-subtle bg-ink-fill/40 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="focus-ring flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-left font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span>{plural(count, { one: "# note", other: "# notes" })}</span>
      </button>
      {open ? (
        <div className="border-t border-border-subtle px-3 py-2.5 text-warning-ink">
          <NoteGroups
            missingDependencies={missingDependencies}
            warnings={warnings}
            label={(file) => file}
            open={onOpenFile}
            importDependency={importDependency}
          />
        </div>
      ) : null}
    </div>
  );
}

function PackageItemsList({
  agents,
  skills,
  agentMetaByKey,
  skillMetaBySlug,
  onSelect,
}: {
  agents: readonly AgentFileStatus[];
  skills: readonly AgentFileStatus[];
  agentMetaByKey: ItemMetaMap;
  skillMetaBySlug: ItemMetaMap;
  onSelect: (file: AgentFileStatus) => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      {agents.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
            <span>
              <Trans>Agents</Trans>
            </span>
            <span className="tabular-nums">{agents.length}</span>
          </h3>
          <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
            {agents.map((item) => {
              const meta =
                agentMetaByKey.get(`${item.level}:${item.path}`) ??
                agentMetaByKey.get(`${item.level}:slug:${item.slug}`);
              return (
                <PackageItemRow
                  key={`${item.level}:${item.path}`}
                  item={item}
                  displayName={meta?.name || item.slug}
                  description={meta?.description || ""}
                  onSelect={() => onSelect(item)}
                />
              );
            })}
          </ul>
        </section>
      ) : null}

      {skills.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
            <span>
              <Trans>Skills</Trans>
            </span>
            <span className="tabular-nums">{skills.length}</span>
          </h3>
          <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
            {skills.map((item) => {
              const meta = skillMetaBySlug.get(item.slug);
              return (
                <PackageItemRow
                  key={`${item.level}:${item.path}`}
                  item={item}
                  displayName={meta?.name || item.slug}
                  description={meta?.description || ""}
                  onSelect={() => onSelect(item)}
                />
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function PackageItemRow({
  item,
  displayName,
  description,
  onSelect,
}: {
  item: AgentFileStatus;
  displayName: string;
  description: string;
  onSelect: () => void;
}) {
  const Icon = item.kind === "agent" ? Bot : BookOpen;
  const statusNote =
    item.unavailableReasons.length > 0
      ? t`Unavailable`
      : item.hiddenBy
        ? t`Replaced`
        : item.change
          ? t`Unsaved`
          : null;

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="focus-ring flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-ink-fill"
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
            {statusNote ? (
              <span
                className={cn(
                  "shrink-0 text-xs",
                  item.unavailableReasons.length > 0 ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {statusNote}
              </span>
            ) : null}
          </span>
          {description ? (
            <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{description}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}
