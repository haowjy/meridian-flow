import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileChange, SaveOutcome } from "@meridian/contracts/agents";
import { Button } from "@/components/ui/button";
import { useOpenAgentFile } from "./agent-file-document";
import { openAgentImport } from "./agent-import-store";
import { SentenceList } from "./FindingsChip";
import { findingSentence, groupedFindings } from "./findings";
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

function SavedFiles({ changes }: { changes: AgentFileChange[] }) {
  const list = (
    <ul className="px-2 py-1 text-xs text-foreground">
      {changes.map((change) => (
        <li key={change.path} className="wrap-anywhere">
          {changeLine(change)}
        </li>
      ))}
    </ul>
  );
  if (changes.length <= 8) return list;
  return (
    <details className="px-2 py-1 text-xs text-foreground">
      <summary className="focus-ring cursor-pointer rounded-sm">
        {changes.every(({ change }) => change === "added")
          ? plural(changes.length, { one: "# file added", other: "# files added" })
          : plural(changes.length, { one: "# file change", other: "# file changes" })}
      </summary>
      {list}
    </details>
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
  const fileLink = (file: string, missing = false) => {
    const path = `${outcome.folder}${file}`;
    return projectId && !missing ? (
      <button
        type="button"
        className="focus-ring block max-w-full break-words rounded-sm text-left text-foreground underline underline-offset-2 hover:bg-ink-fill"
        onClick={() => {
          onOpen?.();
          openFile(outcome.level, path);
        }}
      >
        {path}
      </button>
    ) : (
      <span className="break-words text-foreground">{path}</span>
    );
  };
  return (
    <>
      {outcome.outcome === "saved" && outcome.changes.length > 0 ? (
        <SavedFiles changes={outcome.changes} />
      ) : null}
      {errors.size ? (
        <ul>
          {[...errors].map(([file, own]) => {
            const missing = own.some((item) => item.code === "flow.manifest-missing");
            return (
              <li key={file} className="px-2 py-1 text-xs">
                {fileLink(file, missing)}
                {!missing ? (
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
      {missingDependencies.length > 0 ? (
        <ul className="text-foreground text-xs">
          {missingDependencies.map((finding, index) => (
            <li
              key={`${finding.code}-${index}`}
              className="flex items-start justify-between gap-2 px-2 py-1"
            >
              <span className="min-w-0 break-words">{findingSentence(finding)}</span>
              {projectId && finding.dependencyUrl?.startsWith("https://github.com/") ? (
                <Button
                  type="button"
                  variant="quiet"
                  size="meta"
                  className="-my-0.5 shrink-0 text-jade-text"
                  onClick={() => {
                    onOpen?.();
                    openAgentImport(projectId, outcome.level, finding.dependencyUrl);
                  }}
                >
                  <Trans>Import it</Trans>
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {warnings.size ? (
        <ul className="text-foreground text-xs">
          {[...warnings].map(([sentence, fileSet]) => {
            const files = [...fileSet];
            return (
              <li key={sentence} className="px-2 py-1">
                {files.length === 1 ? (
                  <>
                    {fileLink(files[0])}
                    <SentenceList items={[sentence]} className="px-0 pr-0 pl-4" />
                  </>
                ) : (
                  <details>
                    <summary className="focus-ring cursor-pointer break-words rounded-sm">
                      {sentence}{" "}
                      <span className="text-muted-foreground">
                        {plural(files.length, { one: "In # file", other: "In # files" })}
                      </span>
                    </summary>
                    <ul className="space-y-1 py-1 pl-4">
                      {files.map((file) => (
                        <li key={file}>{fileLink(file)}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {outcome.renamed.length ? <SentenceList items={outcome.renamed} /> : null}
    </>
  );
}
