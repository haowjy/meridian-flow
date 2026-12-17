import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentsLevel } from "@meridian/contracts/agents";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { linkChipAttributes } from "@/core/editor/links";
import { cn } from "@/lib/utils";
import { SentenceList } from "./FindingsChip";
import { findingSentence, findingSentenceAt, type groupedFindings } from "./findings";

export function packageRelativePath(folder: string, path: string): string {
  return folder && path.startsWith(folder) ? path.slice(folder.length) : path;
}

export function FileLink({
  label,
  level,
  onOpen,
  className,
}: {
  label: string;
  level?: AgentsLevel;
  onOpen?: () => void;
  className?: string;
}) {
  if (!onOpen) {
    return (
      <span title={label} className={cn("min-w-0 truncate text-muted-foreground", className)}>
        {label}
      </span>
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: Matches shared internal link chip styling ([data-link-chip][role="link"]).
    <span
      role="link"
      tabIndex={0}
      title={label}
      {...linkChipAttributes({ state: "filled", icon: level === "user" ? "home" : "file" })}
      className={cn(
        "mx-0 inline-block max-w-full cursor-pointer truncate whitespace-nowrap align-middle text-foreground",
        className,
      )}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      {label}
    </span>
  );
}

export function FileList({
  summary,
  className,
  children,
}: {
  summary: string;
  className?: string;
  children: ReactNode[];
}) {
  if (children.length === 0) return null;
  const list = <ul className="space-y-1">{children}</ul>;
  if (children.length <= 8) {
    return <div className={cn("text-xs text-foreground", className)}>{list}</div>;
  }
  return (
    <details className={cn("text-xs text-foreground", className)}>
      <summary className="focus-ring cursor-pointer rounded-sm">{summary}</summary>
      <div className="max-h-48 overflow-y-auto pt-1 pl-2">{list}</div>
    </details>
  );
}

export type FileChangeGroup = {
  heading: string;
  files: readonly {
    key: string;
    label: string;
    onOpen?: () => void;
  }[];
};

export function GroupedFileChanges({
  groups,
  summary,
  level,
  className,
}: {
  groups: readonly FileChangeGroup[];
  summary: string;
  level?: AgentsLevel;
  className?: string;
}) {
  const nonEmpty = groups.filter((group) => group.files.length > 0);
  const total = nonEmpty.reduce((count, group) => count + group.files.length, 0);
  if (total === 0) return null;
  const content = (
    <div className="flex flex-col gap-2">
      {nonEmpty.map((group) => (
        <div key={group.heading} className="flex flex-col gap-1">
          <p className="text-[11px] font-medium text-muted-foreground">{group.heading}</p>
          <ul className="space-y-1">
            {group.files.map((file) => (
              <li key={file.key} className="flex min-w-0">
                <FileLink label={file.label} level={level} onOpen={file.onOpen} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
  if (total <= 8) {
    return <div className={cn("text-xs text-foreground", className)}>{content}</div>;
  }
  return (
    <details className={cn("text-xs text-foreground", className)}>
      <summary className="focus-ring cursor-pointer rounded-sm">{summary}</summary>
      <div className="max-h-48 overflow-y-auto pt-1 pl-2">{content}</div>
    </details>
  );
}

type FindingGroups = ReturnType<typeof groupedFindings>;

export function ErrorGroups({
  errors,
  level,
  label,
  open,
  note,
}: {
  errors: FindingGroups["errors"];
  level?: AgentsLevel;
  label: (file: string) => string;
  open?: (file: string) => void;
  note?: (file: string, missing: boolean) => ReactNode;
}) {
  return (
    <ul className="space-y-1.5">
      {[...errors].map(([file, own]) => {
        const missing = own.some((item) => item.code === "flow.manifest-missing");
        return (
          <li key={file} className="min-w-0">
            {file ? (
              <div className="flex min-w-0">
                <FileLink
                  label={label(file)}
                  level={level}
                  onOpen={open && !missing ? () => open(file) : undefined}
                />
              </div>
            ) : null}
            {note?.(file, missing)}
            <SentenceList items={own.map(findingSentence)} className="px-0 pr-0 pl-4" />
          </li>
        );
      })}
    </ul>
  );
}

export function NoteGroups({
  missingDependencies,
  warnings,
  level,
  label,
  open,
  reinstallDependencies,
}: Omit<FindingGroups, "errors"> & {
  level?: AgentsLevel;
  label: (file: string) => string;
  open?: (file: string) => void;
  reinstallDependencies?: { onClick: () => void; pending: boolean };
}) {
  const link = (file: string) => (
    <div className="flex min-w-0">
      <FileLink label={label(file)} level={level} onOpen={open ? () => open(file) : undefined} />
    </div>
  );
  return (
    <ul className="space-y-1.5 text-foreground">
      {missingDependencies.map((finding, index) => (
        <li key={`${finding.code}-${index}`} className="flex items-start justify-between gap-2">
          <span className="min-w-0 break-words">{findingSentenceAt(finding, level)}</span>
          {reinstallDependencies ? (
            <Button
              type="button"
              variant="quiet"
              size="meta"
              disabled={reinstallDependencies.pending}
              className="-my-0.5 shrink-0 text-jade-text"
              onClick={reinstallDependencies.onClick}
            >
              <span className="grid">
                <span
                  aria-hidden={reinstallDependencies.pending}
                  className={cn(
                    "col-start-1 row-start-1",
                    reinstallDependencies.pending && "invisible",
                  )}
                >
                  <Trans>Reinstall</Trans>
                </span>
                <span
                  aria-hidden={!reinstallDependencies.pending}
                  className={cn(
                    "col-start-1 row-start-1",
                    !reinstallDependencies.pending && "invisible",
                  )}
                >
                  <Trans>Reinstalling…</Trans>
                </span>
              </span>
            </Button>
          ) : null}
        </li>
      ))}
      {[...warnings].map(([sentence, fileSet]) => {
        const files = [...fileSet].filter(Boolean);
        return (
          <li key={sentence} className="break-words">
            {files.length === 0 ? (
              sentence
            ) : files.length === 1 ? (
              <>
                {link(files[0])}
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
                <ul className="space-y-0.5 py-1 pl-4">
                  {files.map((file) => (
                    <li key={file}>{link(file)}</li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );
}
