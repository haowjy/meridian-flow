import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFileChange,
  type AgentPackageStatus,
  agentsRootOf,
} from "@meridian/contracts/agents";
import { FolderOpen, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useAgentFileDocument, useOpenAgentFile } from "./agent-file-document";
import { scopeLabelOf } from "./agents-flat-list";
import { SentenceList } from "./FindingsChip";
import { findingSentence, groupedFindings } from "./findings";
import { PackageSave } from "./PackageSave";
import { type PackageRef, packageImportOf, packageTitleOf } from "./package-save";
import { usePackageUpdates } from "./package-update";
import { SavedDiffDialog } from "./SavedDiffDialog";
import { useTakeUpstreamFile } from "./take-upstream-file";
import { UndoUpdate, UpdateResult } from "./UpdateResult";

export type PackageDetailsTarget =
  | { kind: "builtin"; path: string }
  | { kind: "package"; pkg: PackageRef; itemPath?: string };

type DiffTarget = {
  pkg: PackageRef;
  change: AgentFileChange;
  compareWith: "saved" | "upstream";
};

export function PackageDetailsDialog({
  projectId,
  target,
  status,
  writable,
  onOpenFolder,
  onClose,
}: {
  projectId: string;
  target: PackageDetailsTarget | null;
  status: AgentPackageStatus | undefined;
  writable: boolean;
  onOpenFolder?: () => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<PackageDetailsTarget | null>(target);
  if (target && target !== shown) setShown(target);
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);
  const documentOf = useAgentFileDocument(projectId);
  const openFile = useOpenAgentFile(projectId);
  const updates = usePackageUpdates(projectId);
  const takeUpstream = useTakeUpstreamFile(projectId);

  const isBuiltin = shown?.kind === "builtin";
  const pkg = shown?.kind === "package" ? shown.pkg : null;
  const title = isBuiltin ? t`Flow` : pkg ? packageTitleOf(pkg, status) : "";
  const scopeLabel = isBuiltin ? t`Built-in` : pkg ? scopeLabelOf(pkg.level) : "";
  const importInfo = pkg ? packageImportOf(status) : null;
  const hasUnreadableImport =
    status?.findings.some((finding) => finding.code === "flow.import-record-unreadable") ?? false;
  const hasDuplicateImport =
    status?.findings.some((finding) => finding.code === "flow.import-duplicate") ?? false;
  const canUpdate =
    writable &&
    pkg !== null &&
    status?.state !== "removed" &&
    !hasDuplicateImport &&
    (importInfo !== null || hasUnreadableImport);
  const updateState = pkg ? updates.stateOf(pkg) : null;
  const undoable = writable && pkg !== null && Boolean(importInfo?.undoable);
  const deletedUpstream = importInfo?.deleted ?? [];
  const changes = status?.changes ?? [];
  const { errors, missingDependencies, warnings } = groupedFindings(status?.findings ?? []);
  const errorCount = [...errors.values()].reduce((count, own) => count + own.length, 0);
  const warningCount = warnings.size + missingDependencies.length;
  const openPackageFile = (file: string) => {
    if (!pkg) return;
    onClose();
    openFile(pkg.level, `${pkg.folder}${file}`);
  };

  const locationPath = (() => {
    if (!shown) return null;
    if (shown.kind === "builtin") return shown.path;
    const root = agentsRootOf(shown.pkg.level);
    const prefix = root.scheme === "home" ? `~/${root.path}` : root.path;
    const tail = shown.itemPath ?? shown.pkg.folder;
    return tail ? `${prefix}/${tail}` : `${prefix}/`;
  })();

  return (
    <>
      <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="flex max-h-[85svh] w-[calc(100vw-1rem)] flex-col overflow-hidden p-5 sm:w-full sm:max-w-md sm:p-6">
          <DialogHeader className="shrink-0 pr-8 text-left">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className={scopeLabel === title ? "sr-only" : undefined}>
              {scopeLabel}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex min-h-0 flex-1 flex-col gap-4">
            <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
              <dt className="text-muted-foreground">
                <Trans>Scope</Trans>
              </dt>
              <dd className="text-foreground">
                {isBuiltin ? <Trans>Built-in (Flow)</Trans> : scopeLabel}
              </dd>

              {locationPath ? (
                <>
                  <dt className="text-muted-foreground">
                    <Trans>Location</Trans>
                  </dt>
                  <dd className="break-all font-mono text-foreground">{locationPath}</dd>
                </>
              ) : null}

              {importInfo?.url ? (
                <>
                  <dt className="text-muted-foreground">
                    <Trans>Source</Trans>
                  </dt>
                  <dd className="break-all font-mono text-foreground">{importInfo.url}</dd>
                </>
              ) : null}

              {importInfo?.version || importInfo?.commit ? (
                <>
                  <dt className="text-muted-foreground">
                    <Trans>Version</Trans>
                  </dt>
                  <dd
                    className="break-all font-mono text-foreground"
                    title={importInfo.commit || undefined}
                  >
                    {[
                      importInfo.version,
                      importInfo.commit ? `(${importInfo.commit.slice(0, 7)})` : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  </dd>
                </>
              ) : null}

              {importInfo && (importInfo.chosen !== undefined || importInfo.requiredBy?.length) ? (
                <>
                  <dt className="text-muted-foreground">
                    <Trans>Membership</Trans>
                  </dt>
                  <dd className="text-foreground">
                    {importInfo.chosen ? (
                      <Trans>Chosen import</Trans>
                    ) : importInfo.requiredBy?.length ? (
                      t`Required by ${importInfo.requiredBy.join(", ")}`
                    ) : (
                      <Trans>Dependency</Trans>
                    )}
                  </dd>
                </>
              ) : null}

              <dt className="text-muted-foreground">
                <Trans>Status</Trans>
              </dt>
              <dd className="text-foreground">
                {isBuiltin ? (
                  <Trans>Always available</Trans>
                ) : status?.state === "removed" ? (
                  <Trans>Removed, awaiting Save</Trans>
                ) : status && status.state !== "saved" ? (
                  changes.length ? (
                    plural(changes.length, {
                      one: "# unsaved change",
                      other: "# unsaved changes",
                    })
                  ) : (
                    <Trans>Unsaved changes</Trans>
                  )
                ) : (
                  <Trans>All changes saved</Trans>
                )}
              </dd>
            </dl>

            {pkg && updateState ? (
              <UpdateResult
                pkg={pkg}
                state={updateState}
                undoable={undoable}
                onUndo={() => void updates.undo(pkg)}
                onDismiss={() => updates.dismiss(pkg)}
                onOpenFile={(levelPath) => {
                  onClose();
                  openFile(pkg.level, levelPath);
                }}
                onCompareFile={(folder, levelPath) =>
                  setDiffTarget({
                    pkg: { level: pkg.level, folder },
                    change: { path: levelPath, change: "changed" },
                    compareWith: "upstream",
                  })
                }
              />
            ) : null}

            {changes.length > 0 && pkg ? (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs font-medium text-muted-foreground">
                  <Trans>Pending changes</Trans>
                </p>
                <ul className="flex max-h-48 flex-col overflow-y-auto rounded-md border border-border-subtle bg-chrome p-1">
                  {changes.map((change) => (
                    <li key={change.path}>
                      <button
                        type="button"
                        className="focus-ring flex w-full min-w-0 items-baseline gap-2 rounded-sm px-2 py-1 text-left text-xs hover:bg-ink-fill"
                        onClick={() => setDiffTarget({ pkg, change, compareWith: "saved" })}
                      >
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate font-mono text-foreground",
                            change.change === "deleted" && "line-through text-muted-foreground",
                          )}
                        >
                          {change.path}
                        </span>
                        <span
                          className={cn(
                            "shrink-0",
                            change.change === "added"
                              ? "text-jade-text"
                              : change.change === "deleted"
                                ? "text-destructive"
                                : "text-muted-foreground",
                          )}
                        >
                          {change.change === "added"
                            ? t`added`
                            : change.change === "deleted"
                              ? t`deleted`
                              : t`changed`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {deletedUpstream.length > 0 && pkg ? (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs font-medium text-muted-foreground">
                  <Trans>Deleted from this import</Trans>
                </p>
                <ul className="flex max-h-40 flex-col overflow-y-auto rounded-md border border-border-subtle bg-chrome p-1">
                  {deletedUpstream.map((file) => {
                    const levelPath = `${pkg.folder}${file}`;
                    const pending = takeUpstream.isPending(pkg.level, levelPath);
                    return (
                      <li
                        key={file}
                        className="flex items-center justify-between gap-2 px-2 py-1 text-xs"
                      >
                        <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground line-through">
                          {file}
                        </span>
                        {writable ? (
                          <Button
                            type="button"
                            variant="quiet"
                            size="meta"
                            className="shrink-0"
                            disabled={pending}
                            onClick={() =>
                              void takeUpstream.take({ level: pkg.level, path: levelPath })
                            }
                          >
                            {pending ? <Trans>Restoring…</Trans> : <Trans>Take upstream's</Trans>}
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {errorCount > 0 ? (
              <div className="flex flex-col gap-1.5 rounded-md border border-destructive/30 bg-destructive-tint p-2.5 text-xs text-destructive">
                <p className="font-medium">
                  {plural(errorCount, { one: "# error", other: "# errors" })}
                </p>
                <ul className="space-y-1.5">
                  {[...errors].map(([file, own]) => {
                    const missing = own.some((item) => item.code === "flow.manifest-missing");
                    return (
                      <li key={file} className="break-words">
                        {file ? (
                          pkg && !missing ? (
                            <button
                              type="button"
                              className="focus-ring max-w-full break-all rounded-sm text-left font-mono font-medium text-foreground underline underline-offset-2 hover:bg-ink-fill"
                              onClick={() => openPackageFile(file)}
                            >
                              {file}
                            </button>
                          ) : (
                            <span className="break-all font-mono font-medium text-foreground">
                              {file}
                            </span>
                          )
                        ) : null}
                        <SentenceList items={own.map(findingSentence)} className="px-0 pr-0 pl-4" />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {warningCount > 0 ? (
              <div className="flex flex-col gap-1.5 rounded-md border border-warning/40 bg-warning-tint p-2.5 text-xs text-warning-ink">
                <p className="font-medium">
                  {plural(warningCount, { one: "# note", other: "# notes" })}
                </p>
                <ul className="space-y-1.5 text-foreground">
                  {missingDependencies.map((finding, index) => (
                    <li key={`${finding.code}-${index}`} className="break-words">
                      {findingSentence(finding)}
                    </li>
                  ))}
                  {[...warnings].map(([sentence, fileSet]) => {
                    const files = [...fileSet].filter(Boolean);
                    return (
                      <li key={sentence} className="break-words">
                        {files.length === 0 ? (
                          sentence
                        ) : files.length === 1 ? (
                          <div className="flex flex-col gap-0.5">
                            {pkg ? (
                              <button
                                type="button"
                                className="focus-ring w-fit max-w-full break-all rounded-sm text-left font-mono font-medium text-foreground underline underline-offset-2 hover:bg-ink-fill"
                                onClick={() => openPackageFile(files[0])}
                              >
                                {files[0]}
                              </button>
                            ) : (
                              <span className="break-all font-mono font-medium">{files[0]}</span>
                            )}
                            <span>{sentence}</span>
                          </div>
                        ) : (
                          <details>
                            <summary className="focus-ring cursor-pointer break-words rounded-sm">
                              {sentence}{" "}
                              <span className="text-muted-foreground">
                                {plural(files.length, { one: "In # file", other: "In # files" })}
                              </span>
                            </summary>
                            <ul className="space-y-0.5 py-1 pl-4">
                              {files.map((file) => (
                                <li key={file} className="break-all font-mono">
                                  {pkg ? (
                                    <button
                                      type="button"
                                      className="focus-ring max-w-full break-all rounded-sm text-left text-foreground underline underline-offset-2 hover:bg-ink-fill"
                                      onClick={() => openPackageFile(file)}
                                    >
                                      {file}
                                    </button>
                                  ) : (
                                    file
                                  )}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter className="flex shrink-0 flex-wrap items-center justify-between gap-2 sm:justify-between">
            <div>
              {!isBuiltin && onOpenFolder ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onClose();
                    onOpenFolder();
                  }}
                >
                  <FolderOpen aria-hidden className="size-3.5" />
                  <Trans>Open folder</Trans>
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {undoable && updateState?.kind !== "updated" ? (
                <UndoUpdate
                  pkg={pkg}
                  pending={updateState?.kind === "undoing"}
                  failed={updateState?.kind === "undo-failed"}
                  onUndo={() => void updates.undo(pkg)}
                />
              ) : null}
              {canUpdate ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={updateState?.kind === "updating" || updateState?.kind === "undoing"}
                  onClick={() => {
                    if (hasUnreadableImport) {
                      onClose();
                      openFile(pkg.level, `${pkg.folder}import.toml`);
                      return;
                    }
                    void updates.update(pkg);
                  }}
                >
                  <RefreshCw
                    aria-hidden
                    className={cn("size-3.5", updateState?.kind === "updating" && "animate-spin")}
                  />
                  {updateState?.kind === "updating" ? (
                    <Trans>Updating…</Trans>
                  ) : (
                    <Trans>Update</Trans>
                  )}
                </Button>
              ) : null}
              {writable && pkg ? (
                <PackageSave projectId={projectId} pkg={pkg} status={status} />
              ) : null}
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                <Trans>Close</Trans>
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {diffTarget ? (
        <SavedDiffDialog
          projectId={projectId}
          pkg={diffTarget.pkg}
          saveId={status?.saveId ?? null}
          change={diffTarget.change}
          documentId={documentOf(diffTarget.pkg.level, diffTarget.change.path)}
          compareWith={diffTarget.compareWith}
          upstreamCommit={importInfo?.commit ?? null}
          onClose={() => setDiffTarget(null)}
        />
      ) : null}
    </>
  );
}
