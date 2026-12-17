import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import {
  type AgentFileStatus,
  type AgentsLevel,
  agentsLocationOf,
} from "@meridian/contracts/agents";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { sourceAddress } from "@meridian/contracts/protocol";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import type { OpenDocument } from "@/client/stores";
import type { DocumentSession } from "@/core/editor/document-session";
import { DocumentBottomNoticePortal } from "@/features/editor/document-state-slot";
import { CompareBar } from "./CompareBar";
import { FindingsChip, SentenceList } from "./FindingsChip";
import { type FileTrouble, fileTrouble, findingsOfFile } from "./findings";
import { PackageActionReceipts } from "./PackageActionReceipts";
import { PackageSave } from "./PackageSave";
import { packageFolderOf, statusOf } from "./package-reference";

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

function whose(level: AgentsLevel, slug: string): string {
  switch (level) {
    case "project":
      return t`this space's ${slug}`;
    case "user":
      return t`your ${slug}`;
  }
}

export function AgentFileState({
  projectId,
  document,
  session,
  writable,
}: {
  projectId: string;
  document: OpenDocument;
  session: DocumentSession;
  writable: boolean;
}) {
  if (document.kind !== "tracked") return null;
  const at = agentsLocationOf(sourceAddress(document.scheme, document.path));
  return at ? (
    <LevelFileState
      projectId={projectId}
      session={session}
      scheme={document.scheme}
      path={document.path}
      writable={writable}
    />
  ) : null;
}

function LevelFileState({
  projectId,
  session,
  scheme,
  path,
  writable,
}: {
  projectId: string;
  session: DocumentSession;
  scheme: ProjectContextTreeScheme;
  path: string;
  writable: boolean;
}) {
  useLingui();
  const at = agentsLocationOf(sourceAddress(scheme, path));
  const pkg = at ? { level: at.level, folder: packageFolderOf(at.path) } : null;
  const files = useAgentFiles(
    projectId,
    writable && at && pkg ? { ...pkg, path: at.path, session } : undefined,
  );
  if (!at || !pkg) return null;
  const compareBar = (
    <CompareBar
      projectId={projectId}
      documentId={session.documentId}
      file={at}
      surface={`file:${at.path}`}
      writable={writable}
    />
  );
  if (!files) return compareBar;
  const file = agentFileAt(files.files, scheme, path);
  const status = statusOf(files.packages, pkg);
  const trouble = fileTrouble(
    file,
    findingsOfFile(status?.findings ?? [], at.path.slice(pkg.folder.length)),
  );

  return (
    <>
      {compareBar}
      <div
        className="flex min-w-0 shrink-0 flex-nowrap items-center gap-1 empty:hidden"
        data-agent-file-state
      >
        {trouble ? (
          <TroubleChip
            name={file?.slug ?? at.path.split("/").at(-1) ?? at.path}
            trouble={trouble}
          />
        ) : null}
        {writable ? (
          <PackageSave
            projectId={projectId}
            pkg={pkg}
            status={status}
            look="file"
            filePath={at.path}
            documentId={session.documentId}
            surface={`file:${at.path}`}
            inToolbar
          />
        ) : null}
      </div>
      {writable ? (
        <DocumentBottomNoticePortal>
          <PackageActionReceipts
            projectId={projectId}
            pkg={pkg}
            surface={`file:${at.path}`}
            look="pill"
            autoDismiss
          />
        </DocumentBottomNoticePortal>
      ) : null}
    </>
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
