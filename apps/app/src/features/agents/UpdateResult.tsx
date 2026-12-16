import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { UpdateImportResponse } from "@meridian/contracts/agents";
import { Button } from "@/components/ui/button";
import { importName } from "./package-reference";
import { FileLink, FileList } from "./ResultLists";

type PackageUpdateEntry = Extract<
  UpdateImportResponse,
  { ok: true; status: "updated" }
>["packages"][number];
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
  packages,
  onOpenFile,
  onCompareFile,
}: {
  packages: PackageUpdateEntry[];
  onOpenFile: (levelPath: string) => void;
  onCompareFile: (folder: string, levelPath: string) => void;
}) {
  return (
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto p-2 text-xs" data-update-result>
      {packages.map((entry) => {
        const keptEdits = [...entry.keptEdited, ...entry.keptNewCollision];
        return (
          <div key={entry.folder} className="flex flex-col gap-1.5">
            {packages.length > 1 ? (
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
