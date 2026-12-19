import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { addressTitle } from "@meridian/contracts";
import type { BashFileChange } from "@meridian/contracts/threads";
import {
  bashFailed,
  bashResult,
  bashTaskResult,
  stringInput,
  type ToolCommand,
  type ToolView,
  toolInputObject,
} from "@meridian/thread-client";
import { AlertCircle, FilePlus2, Folder, FolderInput, PenLine, Square, Trash2 } from "lucide-react";
import { useState } from "react";
import { stopSandboxTask } from "@/client/api/threads-api";
import { cn } from "@/lib/utils";
import { ExpandableProse } from "./ClippedExpand";
import { CommandTitle } from "./CommandTitle";
import { commandDescriptor, descriptorFor, toolActivityPhrase } from "./command-descriptor";
import { DocumentName } from "./DocumentName";
import { describeModelMove } from "./document-display-name";
import { useOwnerNames } from "./owner-names";
import { failureText } from "./tool-failure";
import type { ToolRenderer } from "./tool-renderers";

export const BASH_RENDERER: ToolRenderer = {
  title: (tool, threadId) => <BashTitle tool={tool} threadId={threadId} />,
  expand: (tool) => {
    const command = stringInput(toolInputObject(tool), "command")?.trim();
    if (!command && !bashResult(tool.result)) return null;
    return () => <BashDetail tool={tool} />;
  },
};

export const BASH_TASK_RENDERER: ToolRenderer = {
  title: (tool) => <BashTaskTitle tool={tool} />,
  expand: (tool) => {
    if (!bashTaskResult(tool.result) && !tool.isError) return null;
    return () => <BashTaskDetail tool={tool} />;
  },
};

function BashTitle({ tool, threadId }: { tool: ToolView; threadId?: string }) {
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const { verb, parameter } = toolActivityPhrase(tool);
  if (tool.isError) {
    return (
      <CommandTitle
        verb={descriptorFor(tool).failureVerb()}
        parameter={
          parameter ? (
            <span className="min-w-0 truncate font-mono text-xs">{parameter}</span>
          ) : undefined
        }
      />
    );
  }
  const result = tool.status === "complete" ? bashResult(tool.result) : null;
  const task = result?.task;
  const isRunning = task?.status === "running";
  const filesCue = result && !isRunning ? bashFilesCue(result.files) : null;
  const statusCue = isRunning
    ? task.monitor
      ? t`Running in background`
      : t`Running in background (unmonitored)`
    : task?.status === "stopped"
      ? t`Stopped`
      : task?.status === "timed_out"
        ? t`Timed out`
        : null;

  const handleStop = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!threadId || !task || stopping) return;
    setStopping(true);
    setStopFailed(false);
    try {
      await stopSandboxTask(threadId, task.id);
    } catch {
      setStopping(false);
      setStopFailed(true);
    }
  };

  if (!parameter && !filesCue && !statusCue) return <CommandTitle verb={verb} />;
  return (
    <CommandTitle
      verb={isRunning ? t`Running` : verb}
      parameter={
        <span className="flex min-w-0 flex-wrap items-center gap-[var(--chat-space-block)]">
          {parameter ? (
            <span className="min-w-0 truncate font-mono text-xs">{parameter}</span>
          ) : null}
          {statusCue ? (
            <span className="shrink-0 text-xs text-muted-foreground">{statusCue}</span>
          ) : null}
          {filesCue ? (
            <span className="shrink-0 text-xs text-muted-foreground">{filesCue}</span>
          ) : null}
          {isRunning && threadId ? (
            <button
              type="button"
              disabled={stopping}
              onClick={handleStop}
              className="focus-ring relative z-10 inline-flex shrink-0 items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-xs font-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <Square className="size-2.5 fill-current" aria-hidden />
              {stopping ? t`Stopping…` : t`Stop`}
            </button>
          ) : null}
          {stopFailed ? (
            <span className="shrink-0 text-xs text-destructive">{t`Couldn't stop`}</span>
          ) : null}
        </span>
      }
    />
  );
}

function BashTaskTitle({ tool }: { tool: ToolView }) {
  if (tool.isError) return descriptorFor(tool).failureVerb();
  const { verb, parameter } = toolActivityPhrase(tool);
  const result = tool.status === "complete" ? bashTaskResult(tool.result) : null;
  const statusCue = result
    ? result.status === "running"
      ? result.monitor
        ? t`Running`
        : t`Running (unmonitored)`
      : result.status === "completed"
        ? t`Completed`
        : result.status === "stopped"
          ? t`Stopped`
          : result.status === "timed_out"
            ? t`Timed out`
            : t`Failed`
    : null;
  if (!parameter && !statusCue) return <CommandTitle verb={verb} />;
  return (
    <CommandTitle
      verb={verb}
      parameter={
        <span className="flex min-w-0 items-baseline gap-[var(--chat-space-block)]">
          {parameter ? (
            <span className="min-w-0 truncate font-mono text-xs">{parameter}</span>
          ) : null}
          {statusCue ? (
            <span className="shrink-0 text-xs text-muted-foreground">{statusCue}</span>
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

const CHANGE_COMMAND = {
  edited: "edit",
  created: "create",
  folder: "create",
  moved: "move",
  copied: "move",
  deleted: "delete",
} as const satisfies Record<BashFileChange["change"], ToolCommand>;

// A shell path is a literal name: `#` and `?` are part of it, not an href suffix to cut.
const fileName = (path: string) => addressTitle(path) ?? path;

function FileChangeIcon({ file }: { file: BashFileChange }) {
  if (file.failed) {
    return <AlertCircle className="mt-1 size-3 shrink-0 self-start text-destructive" aria-hidden />;
  }
  const className = "size-3 shrink-0 self-center text-muted-foreground";
  switch (file.change) {
    case "edited":
      return <PenLine className={className} aria-hidden />;
    case "copied":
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
  const names = useOwnerNames();
  const rowClass = "flex min-w-0 items-baseline gap-[var(--chat-space-inline)] py-0.5 text-sm";
  if (file.failed) {
    return (
      <li className={rowClass}>
        <FileChangeIcon file={file} />
        <span className="min-w-0 break-words">
          <span className="text-destructive">
            {commandDescriptor(CHANGE_COMMAND[file.change]).failureVerb()}{" "}
            {fileName(file.from ?? file.path)}
          </span>{" "}
          <span className="text-muted-foreground">({file.failed})</span>
        </span>
      </li>
    );
  }
  const verbClass = "min-w-0 shrink truncate text-muted-foreground";
  return (
    <li className={rowClass}>
      <FileChangeIcon file={file} />
      {file.change === "edited" ? (
        <>
          <span className={verbClass}>{t`Edited`}</span>
          <DocumentName path={file.path} name={fileName(file.path)} />
        </>
      ) : file.change === "created" ? (
        <>
          <span className={verbClass}>{t`Created`}</span>
          <DocumentName path={file.path} name={fileName(file.path)} />
        </>
      ) : file.change === "folder" ? (
        <>
          <span className={verbClass}>{t`Created folder`}</span>
          <span className="min-w-0 truncate text-foreground">{fileName(file.path)}</span>
        </>
      ) : file.change === "moved" || file.change === "copied" ? (
        <>
          <span className={verbClass}>
            {file.change === "copied"
              ? t`Copied ${fileName(file.from ?? file.path)} to`
              : t`Moved ${fileName(file.from ?? file.path)} to`}
          </span>
          <DocumentName
            path={file.path}
            name={describeModelMove(file.from ?? file.path, file.path, names).place}
          />
        </>
      ) : (
        <>
          <span className={verbClass}>{t`Deleted`}</span>
          <span className="min-w-0 truncate text-foreground">{fileName(file.path)}</span>
        </>
      )}
    </li>
  );
}

function BashDetail({ tool }: { tool: ToolView }) {
  const command = stringInput(toolInputObject(tool), "command")?.trim();
  const result = bashResult(tool.result);
  const failed = bashFailed(tool);
  const isRunning = result?.task?.status === "running";
  const stdout = result?.stdout ? result.stdout.replace(/\n$/, "") : "";
  const stderr = result?.stderr ? result.stderr.replace(/\n$/, "") : "";
  const hasFiles = Boolean(result && result.files.length > 0);
  const showExitCode = Boolean(!isRunning && failed && result && result.exitCode !== 0);
  const showWaiting = Boolean(isRunning && !stdout && !stderr);
  const showNoOutput = Boolean(result && !isRunning && !stdout && !stderr && !failed && !hasFiles);
  const hasBody = Boolean(stdout || stderr || showWaiting || showNoOutput || showExitCode);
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
              {showWaiting ? (
                <p className="text-xs text-muted-foreground">
                  <Trans>Waiting for output…</Trans>
                </p>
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

function BashTaskDetail({ tool }: { tool: ToolView }) {
  const result = bashTaskResult(tool.result);
  const toolError =
    tool.isError && !result && tool.result != null ? failureText(tool.result) : null;
  if (!result) {
    return toolError ? <p className="text-sm text-destructive">{toolError}</p> : null;
  }
  const stdout = result.stdoutTail.replace(/\n$/, "");
  const stderr = result.stderrTail.replace(/\n$/, "");
  const elapsedSec = Math.round(result.elapsedMs / 1_000);
  const hasFiles = result.files.length > 0;

  return (
    <div className="space-y-[var(--chat-space-block)]">
      {hasFiles ? (
        <ul className="space-y-0.5">
          {result.files.map((file, index) => (
            <BashFileRow
              key={`${index}:${file.change}:${file.from ?? ""}:${file.path}`}
              file={file}
            />
          ))}
        </ul>
      ) : null}
      <div className="chat-card min-w-0 bg-ink-fill">
        <div className="flex min-w-0 items-start gap-1.5 font-mono text-xs">
          <span className="select-none text-muted-foreground" aria-hidden>
            $
          </span>
          <div className="min-w-0 flex-1">
            <Monospace text={result.command} className="text-muted-foreground" />
          </div>
          <span className="shrink-0 text-muted-foreground">{elapsedSec}s</span>
        </div>
        {stdout || stderr ? (
          <div className="mt-[var(--chat-card-pad-y)] min-w-0 space-y-[var(--chat-space-block)] border-t border-border-subtle pt-[var(--chat-card-pad-y)]">
            {stdout ? <Monospace text={stdout} className="text-foreground" /> : null}
            {stderr ? (
              <Monospace
                text={stderr}
                className={
                  result.status === "failed" || result.status === "timed_out"
                    ? "text-destructive"
                    : "text-muted-foreground"
                }
              />
            ) : null}
          </div>
        ) : null}
      </div>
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
