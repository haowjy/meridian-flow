import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SentenceList } from "./FindingsChip";
import { findingSentence, type groupedFindings } from "./findings";

export function FileLink({
  label,
  onOpen,
  className,
}: {
  label: string;
  onOpen?: () => void;
  className?: string;
}) {
  if (!onOpen) return <span className={cn("text-foreground", className)}>{label}</span>;
  return (
    <button
      type="button"
      className={cn(
        "focus-ring max-w-full rounded-sm text-left text-foreground underline underline-offset-2 hover:bg-ink-fill",
        className,
      )}
      onClick={onOpen}
    >
      {label}
    </button>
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
  const list = <ul className="space-y-0.5">{children}</ul>;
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

type FindingGroups = ReturnType<typeof groupedFindings>;

export function ErrorGroups({
  errors,
  label,
  open,
  note,
}: {
  errors: FindingGroups["errors"];
  label: (file: string) => string;
  open?: (file: string) => void;
  note?: (file: string, missing: boolean) => ReactNode;
}) {
  return (
    <ul className="space-y-1.5">
      {[...errors].map(([file, own]) => {
        const missing = own.some((item) => item.code === "flow.manifest-missing");
        return (
          <li key={file} className="break-words">
            {file ? (
              <FileLink
                label={label(file)}
                onOpen={open && !missing ? () => open(file) : undefined}
                className="block break-all font-mono"
              />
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
  label,
  open,
  importDependency,
}: Omit<FindingGroups, "errors"> & {
  label: (file: string) => string;
  open?: (file: string) => void;
  importDependency?: (url: string) => void;
}) {
  const link = (file: string) => (
    <FileLink
      label={label(file)}
      onOpen={open ? () => open(file) : undefined}
      className="block break-all font-mono"
    />
  );
  return (
    <ul className="space-y-1.5 text-foreground">
      {missingDependencies.map((finding, index) => {
        const url = finding.dependencyUrl;
        return (
          <li key={`${finding.code}-${index}`} className="flex items-start justify-between gap-2">
            <span className="min-w-0 break-words">{findingSentence(finding)}</span>
            {importDependency && url?.startsWith("https://github.com/") ? (
              <Button
                type="button"
                variant="quiet"
                size="meta"
                className="-my-0.5 shrink-0 text-jade-text"
                onClick={() => importDependency(url)}
              >
                <Trans>Import it</Trans>
              </Button>
            ) : null}
          </li>
        );
      })}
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
