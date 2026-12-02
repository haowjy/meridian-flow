import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type AgentFileChange, type SaveOutcome, shownFindings } from "@meridian/contracts/agents";
import { useOpenAgentFile } from "./agent-file-document";
import { SentenceList } from "./FindingsChip";
import { findingSentence } from "./findings";
import { packageLabel } from "./package-save";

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
  const findings = shownFindings(outcome.findings);
  const files = [...new Set(findings.map((item) => item.file))];
  return (
    <>
      {outcome.outcome === "saved" && outcome.changes.length > 0 ? (
        <ul className="px-2 py-1 text-xs text-foreground">
          {outcome.changes.map((change) => (
            <li key={change.path} className="break-words">
              {changeLine(change)}
            </li>
          ))}
        </ul>
      ) : null}
      {files.length ? (
        <ul>
          {files.map((file) => {
            const path = `${outcome.folder}${file}`;
            const own = findings.filter((item) => item.file === file);
            const missing = own.some((item) => item.code === "flow.manifest-missing");
            const rejected = own.some((item) => item.severity === "error");
            return (
              <li key={file} className="px-2 py-1 text-xs">
                {projectId && !missing ? (
                  <button
                    type="button"
                    className="focus-ring block max-w-full break-words rounded-sm text-left text-foreground hover:bg-ink-fill"
                    onClick={() => {
                      onOpen?.();
                      openFile(outcome.level, path);
                    }}
                  >
                    {path}
                  </button>
                ) : (
                  <span className="text-foreground">{path}</span>
                )}
                {rejected && !missing ? (
                  <span className="block text-destructive">
                    <Trans>Not saved</Trans>
                  </span>
                ) : null}
                <SentenceList items={own.map(findingSentence)} className="px-0 pr-0 pl-4" />
                {outcome.kept.includes(file) ? (
                  <p>
                    <Trans>The previous version stays in use.</Trans>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {outcome.renamed.length ? <SentenceList items={outcome.renamed} /> : null}
    </>
  );
}
