import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { X } from "lucide-react";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { RowWord } from "@/components/app/RowWord";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { importName, type PackageRef, packageLabel } from "./package-save";
import type { PackageUpdateEntry, PackageUpdateState } from "./package-update";
import { FileLink, FileList } from "./ResultLists";

export function UndoUpdate({
  pkg,
  pending,
  failed,
  onUndo,
}: {
  pkg: PackageRef;
  pending: boolean;
  failed: boolean;
  onUndo: () => void;
}) {
  const label = packageLabel(pkg);
  return (
    <RowWord
      tone={failed ? "warning" : "action"}
      word={<Trans>Undo update</Trans>}
      label={t`Undo update of ${label}`}
      sentence={failed ? t`Couldn't undo update` : undefined}
      pending={pending}
      onAction={onUndo}
    />
  );
}

type AppliedChange = { path: string; kind: "replaced" | "added" | "deleted" };

function appliedChangesOf(entry: PackageUpdateEntry): AppliedChange[] {
  return [
    ...entry.replaced.map((path) => ({ path, kind: "replaced" as const })),
    ...entry.created.map((path) => ({ path, kind: "added" as const })),
    ...entry.deleted.map((path) => ({ path, kind: "deleted" as const })),
  ];
}

function appliedLine({ path, kind }: AppliedChange): string {
  switch (kind) {
    case "replaced":
      return t`${path} updated`;
    case "added":
      return t`${path} added`;
    case "deleted":
      return t`${path} removed`;
  }
}

function appliedSummary(entry: PackageUpdateEntry): string {
  const parts: string[] = [];
  if (entry.replaced.length > 0) {
    parts.push(plural(entry.replaced.length, { one: "# file updated", other: "# files updated" }));
  }
  if (entry.created.length > 0) {
    parts.push(plural(entry.created.length, { one: "# file added", other: "# files added" }));
  }
  if (entry.deleted.length > 0) {
    parts.push(plural(entry.deleted.length, { one: "# file removed", other: "# files removed" }));
  }
  return parts.join(", ");
}

function AppliedFiles({ entry }: { entry: PackageUpdateEntry }) {
  return (
    <FileList summary={appliedSummary(entry)}>
      {appliedChangesOf(entry).map((change) => (
        <li key={`${change.kind}:${change.path}`} className="wrap-anywhere font-mono">
          {appliedLine(change)}
        </li>
      ))}
    </FileList>
  );
}

export function UpdateResult({
  pkg,
  state,
  undoable,
  onUndo,
  onDismiss,
  onOpenFile,
  onCompareFile,
}: {
  pkg: PackageRef;
  state: PackageUpdateState;
  undoable: boolean;
  onUndo: () => void;
  onDismiss: () => void;
  onOpenFile: (levelPath: string) => void;
  onCompareFile: (folder: string, levelPath: string) => void;
}) {
  if (state.kind === "updating") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        <Trans>Checking for updates…</Trans>
      </p>
    );
  }
  if (state.kind === "up-to-date") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        <Trans>Up to date</Trans>
      </p>
    );
  }
  if (state.kind === "failed") {
    return <InlineErrorRow message={state.message} />;
  }
  if (state.kind === "undoing") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        <Trans>Undoing update…</Trans>
      </p>
    );
  }
  if (state.kind === "undone") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {state.packages.length > 1 ? (
          plural(state.packages.length, {
            one: "Update undone in # package.",
            other: "Update undone in # packages.",
          })
        ) : (
          <Trans>Update undone.</Trans>
        )}
      </p>
    );
  }
  if (state.kind === "undo-failed") {
    return <InlineErrorRow message={state.message} />;
  }

  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border-subtle bg-chrome p-2.5 text-xs"
      data-update-result
    >
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium text-foreground">
          <Trans>Updated</Trans>
        </p>
        <div className="flex items-center gap-1">
          {undoable ? (
            <UndoUpdate pkg={pkg} pending={false} failed={false} onUndo={onUndo} />
          ) : null}
          <IconButton size="sm" label={t`Dismiss`} onClick={onDismiss}>
            <X aria-hidden />
          </IconButton>
        </div>
      </div>
      {state.packages.map((entry) => {
        const keptEdits = [...entry.keptEdited, ...entry.keptNewCollision];
        return (
          <div key={entry.folder} className="flex flex-col gap-1.5">
            {state.packages.length > 1 ? (
              <p className="font-medium text-muted-foreground">{importName(entry.folder)}</p>
            ) : null}
            <AppliedFiles entry={entry} />

            {keptEdits.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p className="font-medium text-warning-ink">
                  <Trans>Kept your edit</Trans>
                </p>
                <ul className="space-y-1">
                  {keptEdits.map((file) => {
                    const levelPath = `${entry.folder}${file}`;
                    return (
                      <li key={file} className="flex items-center justify-between gap-2">
                        <FileLink
                          label={file}
                          onOpen={() => onOpenFile(levelPath)}
                          className="min-w-0 truncate font-mono"
                        />
                        <Button
                          type="button"
                          variant="quiet"
                          size="meta"
                          className="shrink-0"
                          onClick={() => onCompareFile(entry.folder, levelPath)}
                        >
                          <Trans>Compare</Trans>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {entry.keptUpstreamRemoved.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p className="font-medium text-warning-ink">
                  {plural(entry.keptUpstreamRemoved.length, {
                    one: "# file kept because you edited it (removed upstream)",
                    other: "# files kept because you edited them (removed upstream)",
                  })}
                </p>
                <ul className="space-y-1">
                  {entry.keptUpstreamRemoved.map((file) => {
                    const levelPath = `${entry.folder}${file}`;
                    return (
                      <li key={file}>
                        <FileLink
                          label={file}
                          onOpen={() => onOpenFile(levelPath)}
                          className="truncate font-mono"
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {entry.keptDeleted.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p className="font-medium text-muted-foreground">
                  <Trans>Stayed deleted</Trans>
                </p>
                <ul className="space-y-0.5 font-mono text-muted-foreground">
                  {entry.keptDeleted.map((file) => (
                    <li key={file} className="truncate">
                      {file}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {entry.skipped.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p className="font-medium text-muted-foreground">
                  <Trans>Skipped</Trans>
                </p>
                <ul className="space-y-0.5 font-mono text-muted-foreground">
                  {entry.skipped.map((file) => (
                    <li key={file} className="truncate">
                      {file}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
