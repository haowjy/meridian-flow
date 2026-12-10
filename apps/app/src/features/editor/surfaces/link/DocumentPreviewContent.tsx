import { t } from "@lingui/core/macro";
import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { fetchDocumentProperties } from "@/client/api/document-properties-api";
import { getProjectDocumentRead } from "@/client/api/projects-api";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import type { TreeVersion } from "@/core/project-tree/tree-version";
import { cn } from "@/lib/utils";

import {
  type FormattedProperty,
  formatPreviewProperties,
  parseFrontmatterProperties,
  parseMarkdownPreview,
} from "./markdown-preview";

const PREVIEW_STALE_MS = 60_000;

function documentPreviewReadOptions(projectId: string, documentId: string) {
  return queryOptions({
    queryKey: ["link-preview", "read", projectId, documentId] as const,
    queryFn: ({ signal }) => getProjectDocumentRead(projectId, documentId, { signal }),
    staleTime: PREVIEW_STALE_MS,
    retry: false,
  });
}

export function prefetchDocumentPreviewRead(
  queryClient: QueryClient,
  projectId: string,
  documentId: string,
): void {
  void queryClient.prefetchQuery(documentPreviewReadOptions(projectId, documentId));
}

export function DocumentPreview({
  projectId,
  documentId,
  version,
  enabled = true,
  frameClassName,
}: {
  projectId: string;
  documentId: string;
  version?: TreeVersion;
  enabled?: boolean;
  frameClassName?: string;
}) {
  const allTrees = useProjectTrees(projectId, { version });
  const hasStoredProperties = allTrees.find(documentId)?.file.hasProperties === true;

  const readQuery = useQuery({
    ...documentPreviewReadOptions(projectId, documentId),
    enabled,
  });

  const propertiesQuery = useQuery({
    queryKey: ["link-preview", "properties", projectId, documentId],
    queryFn: ({ signal }) => fetchDocumentProperties(projectId, documentId, signal),
    enabled: enabled && hasStoredProperties,
    staleTime: PREVIEW_STALE_MS,
    retry: false,
  });

  const storedProperties = formatPreviewProperties(propertiesQuery.data, 4);
  const readMarkdown =
    readQuery.data && "content" in readQuery.data && typeof readQuery.data.content === "string"
      ? readQuery.data.content
      : "";
  const properties =
    storedProperties.length > 0 ? storedProperties : parseFrontmatterProperties(readMarkdown, 4);

  return (
    <>
      <div className={cn("meridian-link-preview__frame", frameClassName)}>
        <MiniatureMarkdownPreview
          loading={readQuery.isPending}
          error={readQuery.isError}
          data={readQuery.data}
        />
      </div>
      <PreviewPropertyChips properties={properties} />
    </>
  );
}

export function DocumentPreviewSnippet(props: {
  projectId: string;
  documentId: string;
  title: string;
}) {
  return <DocumentPreviewSnippetInner key={`${props.projectId}:${props.documentId}`} {...props} />;
}

function DocumentPreviewSnippetInner({
  projectId,
  documentId,
  title,
}: {
  projectId: string;
  documentId: string;
  title: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [inView]);

  const query = useQuery({
    ...documentPreviewReadOptions(projectId, documentId),
    enabled: inView,
  });

  if (query.data) {
    if (!("content" in query.data) || typeof query.data.content !== "string") return null;

    const blocks = parseMarkdownPreview(query.data.content);
    if (blocks.length === 0) return null;

    const first = blocks[0];
    const skipLeadingTitle =
      blocks.length > 1 &&
      first?.kind === "heading" &&
      first.level === 1 &&
      normalizeForComparison(first.text) === normalizeForComparison(title);
    const snippetBlocks = skipLeadingTitle ? blocks.slice(1, 4) : blocks.slice(0, 3);

    const snippet = snippetBlocks.map((block) => block.text).join(" ");
    if (!snippet) return null;

    return (
      <p className="line-clamp-2 pl-5 text-xs leading-snug text-muted-foreground">{snippet}</p>
    );
  }

  if (query.isError) return null;

  return (
    <div ref={ref} className="flex flex-col gap-1.5 pl-5 pt-0.5" aria-hidden>
      <div className="h-2.5 w-4/5 animate-pulse rounded bg-ink-fill" />
      <div className="h-2.5 w-3/5 animate-pulse rounded bg-ink-fill" />
    </div>
  );
}

function normalizeForComparison(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function MiniatureMarkdownPreview({
  loading,
  error,
  data,
}: {
  loading: boolean;
  error: boolean;
  data: Awaited<ReturnType<typeof getProjectDocumentRead>> | undefined;
}) {
  if (loading) {
    return (
      <div className="flex flex-col gap-1.5 py-0.5" aria-busy="true">
        <div className="h-2.5 w-2/5 animate-pulse rounded bg-ink-fill" />
        <div className="h-2 w-full animate-pulse rounded bg-ink-fill" />
        <div className="h-2 w-4/5 animate-pulse rounded bg-ink-fill" />
      </div>
    );
  }

  if (error || !data) {
    return <div className="text-[11px] text-muted-foreground">{t`Preview unavailable`}</div>;
  }

  if (data.kind === "binary") {
    if (data.fileType === "image") {
      return <img src={data.url} alt="" className="max-h-24 w-full rounded-sm object-contain" />;
    }
    return <div className="text-[11px] text-muted-foreground">{data.mimeType}</div>;
  }

  const blocks = parseMarkdownPreview(data.content);
  if (blocks.length === 0) {
    return <div className="text-[11px] italic text-muted-foreground">{t`Empty document`}</div>;
  }

  return (
    <div className="meridian-link-preview__doc">
      {blocks.map((block, index) => {
        if (block.kind === "heading") {
          return (
            <div
              key={`${block.kind}-${index}`}
              className={cn(
                "truncate font-semibold text-foreground",
                block.level === 1 && "text-[11.5px] leading-snug",
                block.level === 2 && "mt-0.5 text-[11px] leading-snug",
                block.level === 3 && "mt-0.5 text-[10.5px] leading-snug text-foreground/85",
              )}
            >
              {block.text}
            </div>
          );
        }
        if (block.kind === "list-item") {
          return (
            <div
              key={`${block.kind}-${index}`}
              className="flex items-baseline gap-1 text-[10.5px] leading-snug text-muted-foreground"
            >
              <span className="shrink-0 opacity-60" aria-hidden>
                –
              </span>
              <span className="line-clamp-1">{block.text}</span>
            </div>
          );
        }
        return (
          <p
            key={`${block.kind}-${index}`}
            className="line-clamp-2 text-[10.5px] leading-snug text-muted-foreground"
          >
            {block.text}
          </p>
        );
      })}
    </div>
  );
}

function PreviewPropertyChips({ properties }: { properties: readonly FormattedProperty[] }) {
  if (properties.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 pt-0.5">
      {properties.map((prop) => (
        <span
          key={prop.key}
          className="inline-flex max-w-full items-baseline gap-1 truncate rounded bg-ink-fill px-1.5 py-0.5 text-[10.5px] leading-tight text-muted-foreground"
        >
          <span className="font-medium text-foreground/80">{prop.key}:</span>
          <span className="truncate">{prop.value}</span>
        </span>
      ))}
    </div>
  );
}
