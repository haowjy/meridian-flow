import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileChange, AgentsLevel, SaveOutcome } from "@meridian/contracts/agents";
import {
  sameAgentPackage,
  useAgentCommandRecords,
  useAgentCommands,
} from "@/client/query/agent-commands";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useOpenAgentFile } from "./agent-file-document";
import { SentenceList } from "./FindingsChip";
import { groupedFindings } from "./findings";
import { packageLabel } from "./package-reference";
import { ErrorGroups, GroupedFileChanges, NoteGroups, packageRelativePath } from "./ResultLists";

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
  const toItem = (change: AgentFileChange, openable: boolean) => ({
    key: change.path,
    label: packageRelativePath(folder, change.path),
    onOpen: openable && onOpenFile ? () => onOpenFile(change.path) : undefined,
  });
  return (
    <GroupedFileChanges
      className="px-2 py-1"
      level={level}
      summary={
        changes.every(({ change }) => change === "added")
          ? plural(changes.length, { one: "# file added", other: "# files added" })
          : plural(changes.length, { one: "# file change", other: "# file changes" })
      }
      groups={[
        {
          heading: t`Added`,
          files: changes.filter((c) => c.change === "added").map((c) => toItem(c, true)),
        },
        {
          heading: t`Changed`,
          files: changes.filter((c) => c.change === "changed").map((c) => toItem(c, true)),
        },
        {
          heading: t`Removed`,
          files: changes.filter((c) => c.change === "deleted").map((c) => toItem(c, false)),
        },
      ]}
    />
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
  const { canEditSpace } = useSpaceRole(projectId ?? "");
  const managerCommands = useAgentCommands(projectId ?? "", "manager");
  const commands = useAgentCommandRecords(projectId ?? "");
  const pkg = { level: outcome.level, folder: outcome.folder };
  const writable = outcome.level === "user" || canEditSpace;
  const reinstallingDependencies = commands.some(
    (record) =>
      !record.projectionOnly &&
      record.kind === "agent_update" &&
      record.state === "sending" &&
      sameAgentPackage(pkg, record.body.ref),
  );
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
            reinstallDependencies={
              projectId && outcome.folder && writable
                ? {
                    pending: reinstallingDependencies,
                    onClick: () => {
                      void managerCommands.submit(
                        "agent_update",
                        pkg,
                        { ...pkg, dependenciesOnly: true },
                        packageLabel(pkg),
                      );
                    },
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
