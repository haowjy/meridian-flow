import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { BashFileChange } from "@meridian/contracts/threads";
import {
  bashFailed,
  bashResult,
  stringInput,
  type ToolView,
  toolInputObject,
} from "@meridian/thread-client";
import { AlertCircle, FilePlus2, Folder, FolderInput, PenLine, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { ExpandableProse } from "./ClippedExpand";
import { CommandTitle } from "./CommandTitle";
import { descriptorFor, toolActivityPhrase } from "./command-descriptor";
import { DocumentName } from "./DocumentName";
import { documentDisplayName } from "./document-display-name";
import { failureText } from "./tool-failure";
import type { ToolRenderer } from "./tool-renderers";

export const BASH_RENDERER: ToolRenderer = {
  title: (tool) => <BashTitle tool={tool} />,
  expand: (tool) => {
    const command = stringInput(toolInputObject(tool), "command")?.trim();
    if (!command && !bashResult(tool.result)) return null;
    return () => <BashDetail tool={tool} />;
  },
};

function BashTitle({ tool }: { tool: ToolView }) {
  if (tool.isError) return descriptorFor(tool).failureVerb();
  const { verb, parameter } = toolActivityPhrase(tool);
  const result = tool.status === "complete" ? bashResult(tool.result) : null;
  const filesCue = result ? bashFilesCue(result.files) : null;
  if (!parameter && !filesCue) return <CommandTitle verb={verb} />;
  return (
    <CommandTitle
      verb={verb}
      parameter={
        <span className="flex min-w-0 items-baseline gap-[var(--chat-space-block)]">
          {parameter ? (
            <span className="min-w-0 truncate font-mono text-xs">{parameter}</span>
          ) : null}
          {filesCue ? (
            <span className="shrink-0 text-xs text-muted-foreground">{filesCue}</span>
          ) : null}
        </span>
      }
    />
  );
}

function bashFilesCue(files: readonly BashFileChange[]): string | null {
  if (files.length === 0) return null;
  const failedCount = files.filter((file) => file.failed).length;
  if (failedCount > 0) {
    return plural(failedCount, {
      one: "# file not saved",
      other: "# files not saved",
    });
  }
  return plural(files.length, {
    one: "# file changed",
    other: "# files changed",
  });
}

function failedChangeLine(file: BashFileChange): string {
  const name = documentDisplayName(file.path);
  switch (file.change) {
    case "edited":
      return t`Couldn't save ${name}`;
    case "created":
    case "folder":
      return t`Couldn't create ${name}`;
    case "moved": {
      const from = documentDisplayName(file.from ?? file.path);
      return t`Couldn't move ${from}`;
    }
    case "deleted":
      return t`Couldn't delete ${name}`;
  }
}

function FileChangeIcon({ file }: { file: BashFileChange }) {
  if (file.failed) {
    return <AlertCircle className="size-3 shrink-0 self-center text-destructive" aria-hidden />;
  }
  const className = "size-3 shrink-0 self-center text-muted-foreground";
  switch (file.change) {
    case "edited":
      return <PenLine className={className} aria-hidden />;
    case "created":
      return <FilePlus2 className={className} aria-hidden />;
    case "folder":
      return <Folder className={className} aria-hidden />;
    case "moved":
      return <FolderInput className={className} aria-hidden />;
    case "deleted":
      return <Trash2 className={className} aria-hidden />;
  }
}

function BashFileRow({ file }: { file: BashFileChange }) {
  if (file.failed) {
    return (
      <li className="flex min-w-0 items-baseline gap-[var(--chat-space-inline)] py-0.5 text-sm text-destructive">
        <FileChangeIcon file={file} />
        <span className="min-w-0 truncate">{failedChangeLine(file)}</span>
      </li>
    );
  }
  return (
    <li className="flex min-w-0 items-baseline gap-[var(--chat-space-inline)] py-0.5 text-sm">
      <FileChangeIcon file={file} />
      {file.change === "edited" ? (
        <>
          <span className="shrink-0 text-muted-foreground">{t`Edited`}</span>
          <DocumentName path={file.path} />
        </>
      ) : file.change === "created" ? (
        <>
          <span className="shrink-0 text-muted-foreground">{t`Created`}</span>
          <DocumentName path={file.path} />
        </>
      ) : file.change === "folder" ? (
        <>
          <span className="shrink-0 text-muted-foreground">{t`Created folder`}</span>
          <span className="min-w-0 truncate text-foreground">{documentDisplayName(file.path)}</span>
        </>
      ) : file.change === "moved" ? (
        <>
          <span className="shrink-0 text-muted-foreground">
            {t`Moved ${documentDisplayName(file.from ?? file.path)} to`}
          </span>
          <DocumentName path={file.path} />
        </>
      ) : (
        <>
          <span className="shrink-0 text-muted-foreground">{t`Deleted`}</span>
          <span className="min-w-0 truncate text-foreground">{documentDisplayName(file.path)}</span>
        </>
      )}
    </li>
  );
}

function BashDetail({ tool }: { tool: ToolView }) {
  const command = stringInput(toolInputObject(tool), "command")?.trim();
  const result = bashResult(tool.result);
  const failed = bashFailed(tool);
  const stdout = result?.stdout ? result.stdout.replace(/\n$/, "") : "";
  const stderr = result?.stderr ? result.stderr.replace(/\n$/, "") : "";
  const hasFiles = Boolean(result && result.files.length > 0);
  const showExitCode = Boolean(failed && result && result.exitCode !== 0);
  const showNoOutput = Boolean(result && !stdout && !stderr && !failed && !hasFiles);
  const hasBody = Boolean(stdout || stderr || showNoOutput || showExitCode);
  const toolError =
    tool.isError && !result && tool.result != null ? failureText(tool.result) : null;

  return (
    <div className="space-y-[var(--chat-space-block)]">
      {toolError ? <p className="text-sm text-destructive">{toolError}</p> : null}
      {hasFiles && result ? (
        <ul className="space-y-0.5">
          {result.files.map((file, index) => (
            <BashFileRow
              key={`${index}:${file.change}:${file.from ?? ""}:${file.path}`}
              file={file}
            />
          ))}
        </ul>
      ) : null}
      {command || hasBody ? (
        <div className="chat-card min-w-0 bg-ink-fill">
          {command ? (
            <div className="flex min-w-0 items-start gap-1.5 font-mono text-xs">
              <span className="select-none text-muted-foreground" aria-hidden>
                $
              </span>
              <div className="min-w-0 flex-1">
                <Monospace text={command} className="text-muted-foreground" />
              </div>
            </div>
          ) : null}
          {hasBody ? (
            <div
              className={cn(
                "min-w-0 space-y-[var(--chat-space-block)]",
                command &&
                  "mt-[var(--chat-card-pad-y)] border-t border-border-subtle pt-[var(--chat-card-pad-y)]",
              )}
            >
              {stdout ? <Monospace text={stdout} className="text-foreground" /> : null}
              {stderr ? (
                <Monospace
                  text={stderr}
                  className={failed ? "text-destructive" : "text-muted-foreground"}
                />
              ) : null}
              {showNoOutput ? (
                <p className="text-xs text-muted-foreground">
                  <Trans>No output</Trans>
                </p>
              ) : null}
              {showExitCode && result ? (
                <p className="text-xs text-muted-foreground">
                  <Trans>Exit code {result.exitCode}</Trans>
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Monospace({ text, className }: { text: string; className?: string }) {
  return (
    <ExpandableProse more={<Trans>Show more</Trans>}>
      <pre className={cn("whitespace-pre-wrap break-words font-mono text-xs", className)}>
        {text}
      </pre>
    </ExpandableProse>
  );
}
