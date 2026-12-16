import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import {
  type AgentFileStatus,
  type AgentLevel,
  agentsFileOf,
  agentsLocationOf,
} from "@meridian/contracts/agents";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { packageFileSegment, sourceAddress } from "@meridian/contracts/protocol";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import type { OpenDocument } from "@/client/stores";
import { FindingsChip, SentenceList } from "./FindingsChip";
import { type FileTrouble, fileTrouble, findingsOfFile } from "./findings";
import { PackageSave } from "./PackageSave";
import { packageFolderOf, statusOf } from "./package-reference";
import { UpstreamFileActions } from "./UpstreamFileActions";

export function agentFileAt(
  files: readonly AgentFileStatus[] | null,
  scheme: ProjectContextTreeScheme,
  treePath: string,
): AgentFileStatus | null | undefined {
  const at = agentsLocationOf(sourceAddress(scheme, treePath));
  if (!at) return null;
  if (!files) return undefined;
  return files.find((file) => file.level === at.level && file.path === at.path) ?? null;
}

export function levelLabel(level: AgentLevel): string {
  switch (level) {
    case "project":
      return t`Space`;
    case "user":
      return t`Yours`;
    case "builtin":
      return t`Built-in`;
  }
}

function whose(level: AgentLevel, slug: string): string {
  switch (level) {
    case "project":
      return t`this space's ${slug}`;
    case "user":
      return t`your ${slug}`;
    case "builtin":
      return t`the built-in ${slug}`;
  }
}

export function AgentFileState({
  projectId,
  document,
  touch = false,
  writable,
}: {
  projectId: string;
  document: OpenDocument;
  touch?: boolean;
  writable: boolean;
}) {
  if (document.kind !== "tracked") return null;
  const at = agentsLocationOf(sourceAddress(document.scheme, document.path));
  return at ? (
    <LevelFileState
      projectId={projectId}
      documentId={document.documentId}
      scheme={document.scheme}
      path={packageFileSegment(document.path, document.filetype)}
      touch={touch}
      writable={writable}
    />
  ) : null;
}

function LevelFileState({
  projectId,
  documentId,
  scheme,
  path,
  touch,
  writable,
}: {
  projectId: string;
  documentId: string;
  scheme: ProjectContextTreeScheme;
  path: string;
  touch: boolean;
  writable: boolean;
}) {
  useLingui();
  const files = useAgentFiles(projectId);
  const at = agentsLocationOf(sourceAddress(scheme, path));
  const file = agentFileAt(files?.files ?? null, scheme, path);
  if (!at || !files) return null;
  const pkg = { level: at.level, folder: packageFolderOf(at.path) };
  const status = statusOf(files.packages, pkg);
  const trouble = fileTrouble(
    file,
    findingsOfFile(status?.findings ?? [], at.path.slice(pkg.folder.length)),
  );

  return (
    <span className="flex min-w-0 shrink-0 items-center gap-1" data-agent-file-state>
      {trouble ? (
        <TroubleChip name={file?.slug ?? at.path.split("/").at(-1) ?? at.path} trouble={trouble} />
      ) : null}
      {status?.import && file?.upstream === "edited" && !agentsFileOf(at.path) ? (
        <UpstreamFileActions
          projectId={projectId}
          pkg={pkg}
          path={at.path}
          status={status}
          documentId={documentId}
          writable={writable}
          touch={touch}
        />
      ) : null}
      {writable ? (
        <PackageSave
          projectId={projectId}
          pkg={pkg}
          status={status}
          look="file"
          filePath={at.path}
        />
      ) : null}
    </span>
  );
}

export function TroubleChip({ name, trouble }: { name: string; trouble: FileTrouble }) {
  switch (trouble.kind) {
    case "unavailable":
      return (
        <FindingsChip tone="destructive" word={t`Unavailable`} heading={t`${name} is unavailable`}>
          {() => <SentenceList items={trouble.problems} />}
        </FindingsChip>
      );
    case "errors":
      return (
        <FindingsChip
          tone="destructive"
          word={plural(trouble.problems.length, { one: "# error", other: "# errors" })}
          heading={name}
        >
          {() => <SentenceList items={trouble.problems} />}
        </FindingsChip>
      );
    case "hidden":
      return (
        <FindingsChip
          tone="neutral"
          word={t`Hidden`}
          heading={t`Not used: ${whose(trouble.by, name)} hides it`}
        >
          {() => null}
        </FindingsChip>
      );
    case "notes":
      return (
        <FindingsChip
          tone="neutral"
          word={plural(trouble.notes.length, { one: "# note", other: "# notes" })}
          heading={plural(trouble.notes.length, { one: "# note", other: "# notes" })}
        >
          {() => <SentenceList items={trouble.notes} />}
        </FindingsChip>
      );
  }
}
