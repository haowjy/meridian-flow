import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileChange, AgentsLevel, SaveOutcome } from "@meridian/contracts/agents";
import { useOpenAgentFile } from "./agent-file-document";
import { openAgentImport } from "./agents-manager-store";
import { SentenceList } from "./FindingsChip";
import { groupedFindings } from "./findings";
import { packageLabel } from "./package-reference";
import { ErrorGroups, FileLink, FileList, NoteGroups, packageRelativePath } from "./ResultLists";

export function saveResultHeading(outcome: SaveOutcome): string {
  const label = packageLabel(outcome);
  if (outcome.outcome === "saved") return t`Saved ${label}`;
  if (notSavedCount(outcome)) return t`Nothing saved in ${label}`;
  return t`No changes to save in ${label}`;
}

export function notSavedCount(outcome: SaveOutcome): number {
  return new Set(
    outcome.findings.filter((item) => item.severity === "error").map((item) => item.file),
  ).size;
}

function changeStatus(change: AgentFileChange["change"]): string {
  switch (change) {
    case "added":
      return t`added`;
    case "changed":
      return t`changed`;
    case "deleted":
      return t`deleted`;
  }
}

function SavedFiles({
  changes,
  folder,
  level,
  onOpenFile,
}: {
  changes: AgentFileChange[];
  folder: string;
  level: AgentsLevel;
  onOpenFile?: (levelPath: string) => void;
}) {
  return (
    <FileList
      className="px-2 py-1"
      summary={
        changes.every(({ change }) => change === "added")
          ? plural(changes.length, { one: "# file added", other: "# files added" })
          : plural(changes.length, { one: "# file change", other: "# file changes" })
      }
    >
      {changes.map((change) => {
        const relative = packageRelativePath(folder, change.path);
        const deleted = change.change === "deleted";
        return (
          <li key={change.path} className="flex min-w-0 items-center gap-1.5">
            <FileLink
              label={relative}
              level={level}
              onOpen={!deleted && onOpenFile ? () => onOpenFile(change.path) : undefined}
            />
            <span className="shrink-0 text-muted-foreground">{changeStatus(change.change)}</span>
          </li>
        );
      })}
    </FileList>
  );
}

export function SaveResult({
  outcome,
  projectId,
  onOpen,
}: {
  outcome: SaveOutcome;
  projectId: string | null;
  onOpen?: () => void;
}) {
  const openFile = useOpenAgentFile(projectId ?? "");
  const { errors, missingDependencies, warnings } = groupedFindings(outcome.findings);
  const openLevelPath = projectId
    ? (levelPath: string) => {
        onOpen?.();
        openFile(outcome.level, levelPath);
      }
    : undefined;
  const open = openLevelPath
    ? (file: string) => openLevelPath(`${outcome.folder}${file}`)
    : undefined;
  return (
    <>
      {outcome.outcome === "saved" ? (
        <SavedFiles
          changes={outcome.changes}
          folder={outcome.folder}
          level={outcome.level}
          onOpenFile={openLevelPath}
        />
      ) : null}
      {errors.size ? (
        <div className="px-2 py-1 text-xs">
          <ErrorGroups
            errors={errors}
            level={outcome.level}
            label={(file) => file}
            open={open}
            note={(file, missing) => (
              <>
                {!missing ? (
                  <span className="block text-destructive">
                    <Trans>Not saved</Trans>
                  </span>
                ) : null}
                {outcome.kept.includes(file) ? (
                  <p>
                    <Trans>The previous version stays in use.</Trans>
                  </p>
                ) : null}
              </>
            )}
          />
        </div>
      ) : null}
      {missingDependencies.length || warnings.size ? (
        <div className="px-2 py-1 text-xs">
          <NoteGroups
            missingDependencies={missingDependencies}
            warnings={warnings}
            level={outcome.level}
            label={(file) => file}
            open={open}
            importDependency={
              projectId
                ? (url) => {
                    onOpen?.();
                    openAgentImport(projectId, outcome.level, url);
                  }
                : undefined
            }
          />
        </div>
      ) : null}
      {outcome.renamed.length ? <SentenceList items={outcome.renamed} /> : null}
    </>
  );
}
