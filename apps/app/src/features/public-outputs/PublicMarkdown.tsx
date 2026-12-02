import { createElement, type ReactNode, useMemo } from "react";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { cn } from "@/lib/utils";
import { resolveSnapshotHref } from "./nav-tree";

type HastText = { type: "text"; value: string };
type HastElement = {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
};
type HastNode = HastText | HastElement | { type: string };
type HastRoot = { type: "root"; children: HastNode[] };

const markdownProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: false })
  .use(rehypeSanitize, {
    ...defaultSchema,
    clobberPrefix: "reader-",
  });

const VOID_ELEMENTS = new Set(["br", "hr", "img", "input", "wbr"]);

function hastPropsToReact(
  properties: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!properties) return {};
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "className") {
      props.className = Array.isArray(value) ? value.join(" ") : String(value);
    } else if (key === "colSpan" || key === "rowSpan" || key === "start") {
      props[key] = Number(value);
    } else if (key === "checked" || key === "disabled") {
      props[key] = Boolean(value);
    } else if (
      key === "type" ||
      key === "alt" ||
      key === "title" ||
      key === "id" ||
      key === "align"
    ) {
      props[key] = String(value);
    }
  }
  return props;
}

type RenderContext = {
  slugOrToken: string;
  currentItemKey: string;
  onNavigateItem: (itemKey: string) => void;
};

function renderNode(node: HastNode, key: string, ctx: RenderContext): ReactNode {
  if (node.type === "text" && "value" in node) return node.value;
  if (node.type !== "element" || !("tagName" in node)) return null;

  const el = node;
  const tag = el.tagName;
  const baseProps = hastPropsToReact(el.properties);

  if (tag === "a") {
    const rawHref = typeof el.properties?.href === "string" ? el.properties.href : "";
    const resolved = resolveSnapshotHref(rawHref, ctx.slugOrToken, ctx.currentItemKey);
    const children = el.children.map((child, idx) => renderNode(child, `${key}-${idx}`, ctx));

    if (resolved.kind === "item") {
      return createElement(
        "a",
        {
          ...baseProps,
          key,
          href: `?item=${encodeURIComponent(resolved.itemKey)}${resolved.hash}`,
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            ctx.onNavigateItem(resolved.itemKey);
          },
        },
        children,
      );
    }
    if (resolved.kind === "asset") {
      return createElement(
        "a",
        {
          ...baseProps,
          key,
          href: resolved.url,
          target: "_blank",
          rel: "noopener noreferrer",
          referrerPolicy: "no-referrer",
        },
        children,
      );
    }
    if (resolved.kind === "hash") {
      return createElement("a", { ...baseProps, key, href: resolved.hash }, children);
    }
    if (resolved.kind === "external") {
      return createElement(
        "a",
        {
          ...baseProps,
          key,
          href: resolved.url,
          target: "_blank",
          rel: "noopener noreferrer",
          referrerPolicy: "no-referrer",
        },
        children,
      );
    }
    return createElement("span", { key, className: "text-muted-foreground" }, children);
  }

  if (tag === "img") {
    const rawSrc = typeof el.properties?.src === "string" ? el.properties.src : "";
    const resolved = resolveSnapshotHref(rawSrc, ctx.slugOrToken, ctx.currentItemKey);
    const src =
      resolved.kind === "asset" || resolved.kind === "external" ? resolved.url : undefined;
    if (!src) return null;
    return createElement("img", {
      ...baseProps,
      key,
      src,
      loading: "lazy",
      referrerPolicy: "no-referrer",
    });
  }

  if (tag === "input") {
    return createElement("input", {
      ...baseProps,
      key,
      readOnly: true,
      disabled: true,
    });
  }

  if (VOID_ELEMENTS.has(tag)) {
    return createElement(tag, { ...baseProps, key });
  }

  const children = el.children.map((child, idx) => renderNode(child, `${key}-${idx}`, ctx));
  return createElement(tag, { ...baseProps, key }, children);
}

export function PublicMarkdown({
  markdown,
  slugOrToken,
  currentItemKey,
  onNavigateItem,
  className,
}: {
  markdown: string;
  slugOrToken: string;
  currentItemKey: string;
  onNavigateItem: (itemKey: string) => void;
  className?: string;
}) {
  const rendered = useMemo(() => {
    const mdast = markdownProcessor.parse(markdown);
    const hast = markdownProcessor.runSync(mdast) as unknown as HastRoot;
    const ctx: RenderContext = { slugOrToken, currentItemKey, onNavigateItem };
    return hast.children.map((child, idx) => renderNode(child, `r-${idx}`, ctx));
  }, [markdown, slugOrToken, currentItemKey, onNavigateItem]);

  return <div className={cn("prose-tokens document-prose", className)}>{rendered}</div>;
}
