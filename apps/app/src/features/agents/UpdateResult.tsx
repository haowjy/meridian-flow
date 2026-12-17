import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentsLevel, UpdateImportResponse } from "@meridian/contracts/agents";
import { Button } from "@/components/ui/button";
import { importName } from "./package-reference";
import { FileLink, GroupedFileChanges, packageRelativePath } from "./ResultLists";

type PackageUpdateEntry = Extract<UpdateImportResponse, { ok: true }>["packages"][number];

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
  const toItem = (path: string, openable: boolean) => {
    const levelPath = path.startsWith(entry.folder) ? path : `${entry.folder}${path}`;
    return {
      key: path,
      label: packageRelativePath(entry.folder, path),
      onOpen: openable ? () => onOpenFile(levelPath) : undefined,
    };
  };
  return (
    <GroupedFileChanges
      summary={appliedSummary(entry)}
      level={level}
      groups={[
        { heading: t`Added`, files: entry.created.map((path) => toItem(path, true)) },
        { heading: t`Changed`, files: entry.replaced.map((path) => toItem(path, true)) },
        { heading: t`Removed`, files: entry.deleted.map((path) => toItem(path, false)) },
      ]}
    />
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
                    one: "# file kept because you edited it (removed from original)",
                    other: "# files kept because you edited them (removed from original)",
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
