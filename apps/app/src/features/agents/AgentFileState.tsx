import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFileStatus,
  type AgentLevel,
  agentsLocationOf,
} from "@meridian/contracts/agents";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { sourceAddress } from "@meridian/contracts/protocol";
import { FileDiff, RotateCcw } from "lucide-react";
import { useState } from "react";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import type { OpenDocument } from "@/client/stores";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { FindingsChip, SentenceList } from "./FindingsChip";
import { type FileTrouble, fileTrouble, findingsOfFile } from "./findings";
import { PackageSave } from "./PackageSave";
import { packageFolderOf, statusOf } from "./package-save";
import { SavedDiffDialog } from "./SavedDiffDialog";
import { useTakeUpstreamFile } from "./take-upstream-file";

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
}: {
  projectId: string;
  document: OpenDocument;
  touch?: boolean;
}) {
  if (document.kind !== "tracked") return null;
  const at = agentsLocationOf(sourceAddress(document.scheme, document.path));
  return at ? (
    <LevelFileState
      projectId={projectId}
      documentId={document.documentId}
      scheme={document.scheme}
      path={document.path}
      touch={touch}
    />
  ) : null;
}

function LevelFileState({
  projectId,
  documentId,
  scheme,
  path,
  touch,
}: {
  projectId: string;
  documentId: string;
  scheme: ProjectContextTreeScheme;
  path: string;
  touch: boolean;
}) {
  useLingui();
  const files = useAgentFiles(projectId);
  const takeUpstream = useTakeUpstreamFile(projectId);
  const [compareOpen, setCompareOpen] = useState(false);
  const at = agentsLocationOf(sourceAddress(scheme, path));
  const file = agentFileAt(files?.files ?? null, scheme, path);
  if (!at || !files) return null;
  const pkg = { level: at.level, folder: packageFolderOf(at.path) };
  const status = statusOf(files.packages, pkg);
  const trouble = fileTrouble(
    file,
    findingsOfFile(status?.findings ?? [], at.path.slice(pkg.folder.length)),
  );
  const editedFromUpstream = Boolean(status?.import && file?.upstream === "edited");
  const takingUpstream = takeUpstream.isPending(at.level, at.path);

  return (
    <>
      <span className="flex min-w-0 shrink-0 items-center gap-1" data-agent-file-state>
        {trouble ? (
          <TroubleChip
            name={file?.slug ?? at.path.split("/").at(-1) ?? at.path}
            trouble={trouble}
            touch={touch}
          />
        ) : null}
        {editedFromUpstream ? (
          <>
            {!touch ? (
              <span className="hidden items-center gap-1 sm:inline-flex">
                <Button
                  type="button"
                  variant="quiet"
                  size="meta"
                  className="-my-1"
                  onClick={() => setCompareOpen(true)}
                >
                  <Trans>Compare with upstream</Trans>
                </Button>
                <Button
                  type="button"
                  variant="quiet"
                  size="meta"
                  className="-my-1"
                  disabled={takingUpstream}
                  onClick={() => void takeUpstream.take({ level: at.level, path: at.path })}
                >
                  {takingUpstream ? <Trans>Taking…</Trans> : <Trans>Take upstream's</Trans>}
                </Button>
              </span>
            ) : null}
            <span className={touch ? "inline-flex" : "inline-flex sm:hidden"}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Chip
                    asChild
                    tone="neutral"
                    className={cn("focus-ring cursor-pointer", touch ? "h-11" : "coarse:h-11")}
                  >
                    <button type="button" aria-label={t`Upstream actions`}>
                      <FileDiff aria-hidden className="size-3" />
                      <Trans>Upstream</Trans>
                    </button>
                  </Chip>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setCompareOpen(true)}>
                    <FileDiff aria-hidden className="size-4" />
                    <Trans>Compare with upstream</Trans>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={takingUpstream}
                    onSelect={() => void takeUpstream.take({ level: at.level, path: at.path })}
                  >
                    <RotateCcw aria-hidden className="size-4" />
                    <Trans>Take upstream's</Trans>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </>
        ) : null}
        <PackageSave projectId={projectId} pkg={pkg} status={status} look="file" />
      </span>
      {editedFromUpstream ? (
        <SavedDiffDialog
          projectId={projectId}
          pkg={pkg}
          saveId={status?.saveId ?? null}
          change={compareOpen ? { path: at.path, change: "changed" } : null}
          documentId={documentId}
          compareWith="upstream"
          upstreamCommit={status?.import?.commit ?? null}
          onClose={() => setCompareOpen(false)}
        />
      ) : null}
    </>
  );
}

export function TroubleChip({
  name,
  trouble,
  touch,
}: {
  name: string;
  trouble: FileTrouble;
  touch?: boolean;
}) {
  switch (trouble.kind) {
    case "unavailable":
      return (
        <FindingsChip
          tone="destructive"
          touch={touch}
          word={t`Unavailable`}
          heading={t`${name} is unavailable`}
        >
          {() => <SentenceList items={trouble.problems} />}
        </FindingsChip>
      );
    case "errors":
      return (
        <FindingsChip
          tone="destructive"
          touch={touch}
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
          touch={touch}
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
          touch={touch}
          word={plural(trouble.notes.length, { one: "# note", other: "# notes" })}
          heading={plural(trouble.notes.length, { one: "# note", other: "# notes" })}
        >
          {() => <SentenceList items={trouble.notes} />}
        </FindingsChip>
      );
  }
}
