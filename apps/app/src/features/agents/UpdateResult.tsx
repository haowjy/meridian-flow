import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentsLevel, UpdateImportResponse } from "@meridian/contracts/agents";
import { Button } from "@/components/ui/button";
import { importName } from "./package-reference";
import { FileLink, FileList, packageRelativePath } from "./ResultLists";

type PackageUpdateEntry = Extract<UpdateImportResponse, { ok: true }>["packages"][number];
type AppliedChange = { path: string; kind: "replaced" | "added" | "deleted" };

function appliedChangesOf(entry: PackageUpdateEntry): AppliedChange[] {
  return [
    ...entry.replaced.map((path) => ({ path, kind: "replaced" as const })),
    ...entry.created.map((path) => ({ path, kind: "added" as const })),
    ...entry.deleted.map((path) => ({ path, kind: "deleted" as const })),
  ];
}

function appliedStatus(kind: AppliedChange["kind"]): string {
  switch (kind) {
    case "replaced":
      return t`updated`;
    case "added":
      return t`added`;
    case "deleted":
      return t`removed`;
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

function AppliedFiles({
  entry,
  level,
  onOpenFile,
}: {
  entry: PackageUpdateEntry;
  level: AgentsLevel;
  onOpenFile: (levelPath: string) => void;
}) {
  return (
    <FileList summary={appliedSummary(entry)}>
      {appliedChangesOf(entry).map((change) => {
        const relative = packageRelativePath(entry.folder, change.path);
        const levelPath = change.path.startsWith(entry.folder)
          ? change.path
          : `${entry.folder}${change.path}`;
        const deleted = change.kind === "deleted";
        return (
          <li key={`${change.kind}:${change.path}`} className="flex min-w-0 items-center gap-1.5">
            <FileLink
              label={relative}
              level={level}
              onOpen={!deleted ? () => onOpenFile(levelPath) : undefined}
            />
            <span className="shrink-0 text-muted-foreground">{appliedStatus(change.kind)}</span>
          </li>
        );
      })}
    </FileList>
  );
}

export function UpdateResult({
  packages,
  level,
  onOpenFile,
  onCompareFile,
}: {
  packages: PackageUpdateEntry[];
  level: AgentsLevel;
  onOpenFile: (levelPath: string) => void;
  onCompareFile: (folder: string, levelPath: string) => void;
}) {
  return (
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto p-1 text-xs" data-update-result>
      {packages.map((entry) => {
        const keptEdits = [...entry.keptEdited, ...entry.keptNewCollision];
        return (
          <div key={entry.folder} className="flex flex-col gap-1.5">
            {packages.length > 1 ? (
              <p className="font-medium text-muted-foreground">{importName(entry.folder)}</p>
            ) : null}
            <AppliedFiles entry={entry} level={level} onOpenFile={onOpenFile} />

            {keptEdits.length > 0 ? (
              <div className="flex flex-col gap-1">
                <p className="font-medium text-warning-ink">
                  <Trans>Kept your edit</Trans>
                </p>
                <ul className="space-y-1">
                  {keptEdits.map((file) => {
                    const relative = packageRelativePath(entry.folder, file);
                    const levelPath = `${entry.folder}${relative}`;
                    return (
                      <li key={file} className="flex min-w-0 items-center justify-between gap-2">
                        <FileLink
                          label={relative}
                          level={level}
                          onOpen={() => onOpenFile(levelPath)}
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
                    const relative = packageRelativePath(entry.folder, file);
                    const levelPath = `${entry.folder}${relative}`;
                    return (
                      <li key={file} className="flex min-w-0">
                        <FileLink
                          label={relative}
                          level={level}
                          onOpen={() => onOpenFile(levelPath)}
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
