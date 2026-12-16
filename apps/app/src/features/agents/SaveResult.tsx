import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileChange, SaveOutcome } from "@meridian/contracts/agents";
import { useOpenAgentFile } from "./agent-file-document";
import { openAgentImport } from "./agents-manager-store";
import { SentenceList } from "./FindingsChip";
import { groupedFindings } from "./findings";
import { packageLabel } from "./package-reference";
import { ErrorGroups, FileList, NoteGroups } from "./ResultLists";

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

function changeLine({ path, change }: AgentFileChange): string {
  switch (change) {
    case "added":
      return t`${path} added`;
    case "changed":
      return t`${path} changed`;
    case "deleted":
      return t`${path} deleted`;
  }
}

function SavedFiles({ changes }: { changes: AgentFileChange[] }) {
  return (
    <FileList
      className="px-2 py-1"
      summary={
        changes.every(({ change }) => change === "added")
          ? plural(changes.length, { one: "# file added", other: "# files added" })
          : plural(changes.length, { one: "# file change", other: "# file changes" })
      }
    >
      {changes.map((change) => (
        <li key={change.path} className="wrap-anywhere">
          {changeLine(change)}
        </li>
      ))}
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
  const label = (file: string) => `${outcome.folder}${file}`;
  const open = projectId
    ? (file: string) => {
        onOpen?.();
        openFile(outcome.level, label(file));
      }
    : undefined;
  return (
    <>
      {outcome.outcome === "saved" ? <SavedFiles changes={outcome.changes} /> : null}
      {errors.size ? (
        <div className="px-2 py-1 text-xs">
          <ErrorGroups
            errors={errors}
            label={label}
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
            label={label}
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
