import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFileChange,
  type AgentPackageStatus,
  agentsRootOf,
} from "@meridian/contracts/agents";
import { FolderOpen } from "lucide-react";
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
import { useAgentFileDocument } from "./agent-file-document";
import { scopeLabelOf } from "./agents-flat-list";
import { SentenceList } from "./FindingsChip";
import { findingSentence } from "./findings";
import { PackageSave } from "./PackageSave";
import { type PackageRef, packageImportOf, packageTitleOf } from "./package-save";
import { SavedDiffDialog } from "./SavedDiffDialog";

export type PackageDetailsTarget =
  | { kind: "builtin"; path: string }
  | { kind: "package"; pkg: PackageRef; itemPath?: string };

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
  const [diffChange, setDiffChange] = useState<AgentFileChange | null>(null);
  const documentOf = useAgentFileDocument(projectId);

  const isBuiltin = shown?.kind === "builtin";
  const pkg = shown?.kind === "package" ? shown.pkg : null;
  const title = isBuiltin ? t`Flow` : pkg ? packageTitleOf(pkg, status) : "";
  const scopeLabel = isBuiltin ? t`Built-in` : pkg ? scopeLabelOf(pkg.level) : "";
  const importInfo = pkg ? packageImportOf(status) : null;
  const changes = status?.changes ?? [];
  const errors = (status?.findings ?? [])
    .filter((finding) => finding.severity === "error")
    .map(findingSentence);
  const warnings = (status?.findings ?? [])
    .filter((finding) => finding.severity === "warning")
    .map(findingSentence);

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
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className={scopeLabel === title ? "sr-only" : undefined}>
              {scopeLabel}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-4">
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
                  <dd className="font-mono text-foreground">
                    {[importInfo.version, importInfo.commit ? `(${importInfo.commit})` : null]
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
                        onClick={() => setDiffChange(change)}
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

            {errors.length > 0 ? (
              <div className="flex flex-col gap-1 rounded-md border border-destructive/30 bg-destructive-tint p-2.5 text-xs text-destructive">
                <p className="font-medium">
                  {plural(errors.length, { one: "# error", other: "# errors" })}
                </p>
                <SentenceList items={errors} />
              </div>
            ) : null}

            {warnings.length > 0 ? (
              <div className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning-tint p-2.5 text-xs text-warning-ink">
                <p className="font-medium">
                  {plural(warnings.length, { one: "# note", other: "# notes" })}
                </p>
                <SentenceList items={warnings} />
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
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
            <div className="flex items-center gap-2">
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

      {pkg ? (
        <SavedDiffDialog
          projectId={projectId}
          pkg={pkg}
          saveId={status?.saveId ?? null}
          change={diffChange}
          documentId={diffChange ? documentOf(pkg.level, diffChange.path) : null}
          onClose={() => setDiffChange(null)}
        />
      ) : null}
    </>
  );
}
