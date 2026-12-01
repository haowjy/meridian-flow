import { plural, t } from "@lingui/core/macro";
import type { WebFetchResult, WebSearchHit } from "@meridian/contracts/threads";
import {
  stringInput,
  type ToolView,
  toolInputObject,
  webFetchFailed,
  webFetchResult,
  webSearchFailed,
  webSearchResult,
} from "@meridian/thread-client";
import type { ReactNode } from "react";
import { Chip } from "@/components/ui/chip";
import { formatBytes } from "@/lib/format-size";
import { cn } from "@/lib/utils";
import { Markdown } from "@/rich-content/Markdown";
import { ClippedProse } from "./ClippedExpand";
import { CommandTitle } from "./CommandTitle";
import {
  descriptorFor,
  safeHttpUrl,
  toolActivityPhrase,
  webFetchSelectorLabel,
  webUrlHost,
  webUrlHostAndPath,
} from "./command-descriptor";
import { failureText } from "./tool-failure";
import type { ToolRenderer } from "./tool-renderers";

type WebFetchFileResult = Extract<WebFetchResult, { kind: "file" }>;

const TITLE_DOOR_CLASS =
  "focus-ring relative z-10 -my-2 flex min-w-0 items-baseline rounded-sm py-[var(--chat-space-block)] text-left text-muted-foreground underline decoration-border decoration-1 underline-offset-[3px] transition-colors hover:text-jade-text hover:decoration-jade-text focus-visible:text-jade-text focus-visible:decoration-jade-text";

const INLINE_LINK_CLASS =
  "focus-ring inline-block max-w-full truncate rounded-sm text-compact font-medium text-foreground underline decoration-border decoration-1 underline-offset-[3px] transition-colors hover:text-jade-text hover:decoration-jade-text focus-visible:text-jade-text focus-visible:decoration-jade-text";

const FOOTER_LINK_CLASS =
  "focus-ring inline-flex min-w-0 items-baseline rounded-sm text-xs text-muted-foreground underline decoration-border decoration-1 underline-offset-[3px] transition-colors hover:text-jade-text hover:decoration-jade-text focus-visible:text-jade-text focus-visible:decoration-jade-text";

export const WEB_SEARCH_RENDERER: ToolRenderer = {
  title: (tool) => <WebSearchTitle tool={tool} />,
  expand: (tool) => {
    if (tool.status === "complete" && webSearchFailed(tool)) {
      return () => <p className="text-compact text-destructive">{webSearchFailureCopy(tool)}</p>;
    }
    const result = webSearchResult(tool.result);
    if (result?.kind === "found" && result.results.length > 0) {
      return () => <WebSearchResults hits={result.results} />;
    }
    return null;
  },
};

export const WEB_FETCH_RENDERER: ToolRenderer = {
  title: (tool) => <WebFetchTitle tool={tool} />,
  expand: (tool) => {
    if (tool.status === "complete" && webFetchFailed(tool)) {
      return () => <p className="text-compact text-destructive">{webFetchFailureCopy(tool)}</p>;
    }
    const result = webFetchResult(tool.result);
    if (result?.kind === "page") {
      if (!result.text.trim()) return null;
      return () => <WebPagePreview text={result.text} finalUrl={result.finalUrl} />;
    }
    if (result?.kind === "file") {
      return () => <WebFilePreview file={result} />;
    }
    return null;
  },
};

function WebSearchTitle({ tool }: { tool: ToolView }) {
  const input = toolInputObject(tool);
  const query = stringInput(input, "query");
  if (tool.status === "complete" && webSearchFailed(tool)) {
    return (
      <CommandTitle
        verb={descriptorFor(tool).failureVerb()}
        parameter={query ? <span className="min-w-0 truncate">{`“${query}”`}</span> : undefined}
      />
    );
  }
  const phrase = toolActivityPhrase(tool);
  const result = tool.status === "complete" ? webSearchResult(tool.result) : null;
  const countLabel =
    result?.kind === "found"
      ? result.results.length === 0
        ? t`No results`
        : plural(result.results.length, { one: "# result", other: "# results" })
      : null;

  if (!phrase.parameter && !countLabel) return <CommandTitle verb={phrase.verb} />;
  return (
    <CommandTitle
      verb={phrase.verb}
      parameter={
        <span className="flex min-w-0 items-baseline gap-[var(--chat-space-inline)]">
          {phrase.parameter ? <span className="min-w-0 truncate">{phrase.parameter}</span> : null}
          {countLabel ? (
            <span className="shrink-0 text-xs text-muted-foreground">{countLabel}</span>
          ) : null}
        </span>
      }
    />
  );
}

function WebSearchResults({ hits }: { hits: readonly WebSearchHit[] }) {
  return (
    <div className="chat-card bg-ink-fill">
      <ul>
        {hits.map((hit, index) => (
          <li
            key={`${index}:${hit.url}`}
            className={cn(
              "py-[var(--chat-card-pad-y)]",
              index > 0 && "border-border-subtle border-t",
            )}
          >
            <WebSearchHitRow hit={hit} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function WebSearchHitRow({ hit }: { hit: WebSearchHit }) {
  const href = safeHttpUrl(hit.url);
  const title = hit.title || webUrlHostAndPath(hit.url);
  const location = webUrlHostAndPath(hit.url);
  return (
    <div className="min-w-0">
      <div className="min-w-0">
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className={INLINE_LINK_CLASS}>
            {title}
          </a>
        ) : (
          <span className="block truncate text-compact font-medium text-foreground">{title}</span>
        )}
      </div>
      <div className="flex min-w-0 items-baseline gap-[var(--chat-space-block)] text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{location}</span>
        {hit.published ? <span className="shrink-0">{hit.published}</span> : null}
      </div>
      {hit.snippet ? (
        <p className="mt-0.5 line-clamp-2 text-compact text-muted-foreground">{hit.snippet}</p>
      ) : null}
    </div>
  );
}

function WebFetchTitle({ tool }: { tool: ToolView }) {
  const input = toolInputObject(tool);
  const url = stringInput(input, "url");
  const selector = webFetchSelectorLabel(input);
  const result = tool.status === "complete" ? webFetchResult(tool.result) : null;

  if (tool.status === "complete" && webFetchFailed(tool)) {
    const target = url ? webUrlHostAndPath(url) : undefined;
    return (
      <CommandTitle
        verb={descriptorFor(tool).failureVerb()}
        parameter={
          target || selector ? (
            <TitleMeta>
              {target ? <span className="min-w-0 truncate">{target}</span> : null}
              {selector ? <ModeChip>{selector}</ModeChip> : null}
            </TitleMeta>
          ) : undefined
        }
      />
    );
  }

  if (tool.status !== "complete") {
    const phrase = toolActivityPhrase(tool);
    return (
      <CommandTitle
        verb={phrase.verb}
        parameter={
          phrase.parameter || selector ? (
            <TitleMeta>
              {phrase.parameter ? (
                <span className="min-w-0 truncate">{phrase.parameter}</span>
              ) : null}
              {selector ? <ModeChip>{selector}</ModeChip> : null}
            </TitleMeta>
          ) : undefined
        }
      />
    );
  }

  if (result?.kind === "page") {
    const href = safeHttpUrl(result.finalUrl);
    const host = webUrlHost(result.finalUrl);
    const label = result.title || webUrlHostAndPath(result.finalUrl);
    const showHost = Boolean(result.title) && result.title !== host;
    const modeCue = pageModeCue(result);
    return (
      <CommandTitle
        verb={t`Read`}
        parameter={
          <TitleMeta>
            <ExternalTitleLink href={href} label={label} />
            {showHost ? (
              <span className="shrink-0 text-xs text-muted-foreground">{host}</span>
            ) : null}
            {modeCue ? <ModeChip>{modeCue}</ModeChip> : null}
            {selector ? <ModeChip>{selector}</ModeChip> : null}
          </TitleMeta>
        }
      />
    );
  }

  if (result?.kind === "file") {
    const href = safeHttpUrl(result.finalUrl);
    const host = webUrlHost(result.finalUrl);
    const fileCue = fileKindCue(result);
    return (
      <CommandTitle
        verb={t`Read`}
        parameter={
          <TitleMeta>
            <ExternalTitleLink href={href} label={result.name} />
            <span className="shrink-0 text-xs text-muted-foreground">{host}</span>
            {fileCue ? <ModeChip>{fileCue}</ModeChip> : null}
            {selector ? <ModeChip>{selector}</ModeChip> : null}
          </TitleMeta>
        }
      />
    );
  }

  const phrase = toolActivityPhrase(tool);
  return (
    <CommandTitle
      verb={phrase.verb}
      parameter={
        phrase.parameter || selector ? (
          <TitleMeta>
            {phrase.parameter ? <span className="min-w-0 truncate">{phrase.parameter}</span> : null}
            {selector ? <ModeChip>{selector}</ModeChip> : null}
          </TitleMeta>
        ) : undefined
      }
    />
  );
}

function TitleMeta({ children }: { children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-baseline gap-[var(--chat-space-inline)]">{children}</span>
  );
}

function ModeChip({ children }: { children: ReactNode }) {
  return (
    <Chip kind="label" className="shrink-0 self-center">
      {children}
    </Chip>
  );
}

function ExternalTitleLink({ href, label }: { href: string | null; label: string }) {
  if (!href) return <span className="min-w-0 truncate text-foreground">{label}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => event.stopPropagation()}
      className={TITLE_DOOR_CLASS}
    >
      <span className="min-w-0 truncate">{label}</span>
    </a>
  );
}

function WebPagePreview({ text, finalUrl }: { text: string; finalUrl: string }) {
  const href = safeHttpUrl(finalUrl);
  const host = webUrlHost(finalUrl);
  const footer = href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={FOOTER_LINK_CLASS}>
      <span className="min-w-0 truncate">{t`Open ${host}`}</span>
    </a>
  ) : null;
  return (
    <ClippedProse className="text-tier-quoted" footer={footer}>
      <Markdown>{text}</Markdown>
    </ClippedProse>
  );
}

function WebFilePreview({ file }: { file: WebFetchFileResult }) {
  const href = safeHttpUrl(file.finalUrl);
  const pages =
    file.pageCount !== undefined
      ? plural(file.pageCount, { one: "# page", other: "# pages" })
      : null;
  const footer = href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className={FOOTER_LINK_CLASS}>
      <span className="min-w-0 truncate">{t`Open ${file.name}`}</span>
    </a>
  ) : null;
  return (
    <div className="space-y-[var(--chat-space-inline)]">
      <div className="flex flex-wrap items-baseline gap-x-[var(--chat-space-block)] text-compact text-muted-foreground">
        <span>{webFileGivenLine(file.given)}</span>
        <span className="text-xs">{formatBytes(file.sizeBytes)}</span>
        {pages ? <span className="text-xs">{pages}</span> : null}
      </div>
      {file.text?.trim() ? (
        <ClippedProse className="text-tier-quoted" footer={footer}>
          <Markdown>{file.text}</Markdown>
        </ClippedProse>
      ) : null}
    </div>
  );
}

function pageModeCue(result: Extract<WebFetchResult, { kind: "page" }>): string | null {
  if (result.outline) return t`Outline`;
  if (result.readAs === "rendered") return t`Rendered`;
  if (result.readAs === "whole") return t`Whole page`;
  return null;
}

function fileKindCue(file: WebFetchFileResult): string | null {
  if (file.mediaType === "application/pdf") return t`PDF`;
  if (file.mediaType.startsWith("image/")) return t`Image`;
  if (file.outline) return t`Outline`;
  return null;
}

function webFileGivenLine(given: WebFetchFileResult["given"]): string {
  switch (given) {
    case "media":
      return t`The AI saw this file.`;
    case "text":
      return t`The AI read the text extracted from this file.`;
    case "description":
      return t`The AI can't view this file.`;
  }
}

function webSearchFailureCopy(tool: ToolView): string {
  const result = webSearchResult(tool.result);
  if (result?.kind === "unavailable") return t`Web search isn't available right now.`;
  if (result?.kind === "credits_exhausted") return t`You're out of credits for web search.`;
  return tool.result != null ? failureText(tool.result) : t`Web search failed.`;
}

function webFetchFailureCopy(tool: ToolView): string {
  const result = webFetchResult(tool.result);
  if (!result || result.kind === "page" || result.kind === "file") {
    return tool.result != null ? failureText(tool.result) : t`Couldn't read that page.`;
  }
  switch (result.kind) {
    case "not_found":
      return t`That page couldn't be found.`;
    case "refused":
      switch (result.reason) {
        case "robots":
          return t`This site doesn't allow automated reading.`;
        case "http":
          return t`The site refused access to this page.`;
        case "address":
          return t`That address isn't public, so it can't be fetched.`;
      }
      break;
    case "bot_check":
      return t`The site asked for a human check, so it couldn't be read.`;
    case "no_text":
      return t`That page didn't have readable text.`;
    case "too_large":
      return t`That page or file is too large to read.`;
    case "unreachable":
      return t`Couldn't reach that site.`;
    case "unsupported":
      return t`This file type can't be read.`;
    case "not_given":
      return t`That address wasn't shared in this chat, so it wasn't fetched.`;
    case "aborted":
      return t`Stopped reading before the page finished loading.`;
    case "invalid_selection":
      return t`That section or range wasn't found on the page.`;
  }
}
