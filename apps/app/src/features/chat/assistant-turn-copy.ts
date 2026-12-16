import { readSegment } from "@meridian/contracts/protocol";
import type { AssistantView } from "@meridian/thread-client";
import { harden } from "rehype-harden";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { classifyLinkTarget } from "@/core/editor/links";
import { payloadText } from "./report-payload";

const copyProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(() => (tree, file) => prepareCopyAst(tree as CopyAst, String(file.value)))
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, {
    ...defaultSchema,
    clobberPrefix: "",
    attributes: {
      ...defaultSchema.attributes,
      code: [...(defaultSchema.attributes?.code ?? []), "metastring"],
      span: [...(defaultSchema.attributes?.span ?? []), "dataMeridianLink"],
    },
    protocols: {
      ...defaultSchema.protocols,
      href: [...(defaultSchema.protocols?.href ?? []), "tel"],
    },
  })
  .use(harden, {
    allowedImagePrefixes: ["*"],
    allowedLinkPrefixes: ["*"],
    allowedProtocols: ["*"],
    allowDataImages: true,
  })
  .use(() => (tree) => stripPresentation(tree))
  .use(rehypeStringify);

export function assistantTurnCopyMarkdown({ items, finalFrom }: AssistantView): string {
  return items
    .slice(finalFrom)
    .flatMap((item) => {
      if (item.kind === "text") return [item.text];
      if (item.kind === "report") {
        const payload = payloadText(item.report.payload);
        return [item.report.summary, ...(payload.trim() ? [`\`\`\`json\n${payload}\n\`\`\``] : [])];
      }
      return [];
    })
    .filter((part) => part.trim())
    .join("\n\n");
}

export function assistantTurnCopyHtml(markdown: string): string {
  return String(copyProcessor.processSync(markdown));
}

function stripPresentation(tree: HastNode): void {
  if (!Array.isArray(tree.children)) return;
  tree.children = tree.children.filter(
    (node) => node.type !== "element" || node.tagName !== "button",
  );
  for (const node of tree.children) {
    if (node.type === "element" && node.properties) {
      for (const key of Object.keys(node.properties)) {
        if (
          /^(className|style|role|tabIndex|target|rel)$/.test(key) ||
          (/^(aria|data)[A-Z-]/i.test(key) && key !== "dataMeridianLink")
        ) {
          delete node.properties[key];
        }
      }
    }
    stripPresentation(node);
  }
}

type HastNode = {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

function isPreservedCopyHtml(value: string): boolean {
  const trimmed = value.trimStart();
  return /^<(?:table|img|br)(?:[\s/>]|$)/i.test(trimmed);
}

function sourceSlice(node: CopyAst, source: string): string | null {
  const start = node.position?.start.offset;
  const end = node.position?.end?.offset;
  return typeof start === "number" && typeof end === "number" ? source.slice(start, end) : null;
}

function prepareCopyAst(node: CopyAst, source: string, inInline = false): void {
  if (node.type === "html" && typeof node.value === "string" && !isPreservedCopyHtml(node.value)) {
    const raw = sourceSlice(node, source) ?? node.value;
    if (inInline) {
      node.type = "text";
      node.value = raw;
    } else {
      node.type = "paragraph";
      node.children = [{ type: "text", value: raw }];
      delete node.value;
    }
    return;
  }
  if (node.type === "footnoteReference") {
    const raw = sourceSlice(node, source);
    if (raw) {
      node.type = "text";
      node.value = raw;
      return;
    }
  }
  if (node.type === "footnoteDefinition") {
    const raw = sourceSlice(node, source);
    if (raw) {
      node.type = "paragraph";
      node.children = [{ type: "text", value: raw }];
      return;
    }
  }
  if (node.type === "code" && node.meta) {
    node.data = { ...node.data, hProperties: { ...node.data?.hProperties, metastring: node.meta } };
  }
  const target = node.type === "link" && node.url ? classifyLinkTarget(node.url) : null;
  if (target && target.kind !== "external") {
    const label = node.children?.[0];
    if (
      target.kind === "address" &&
      source[node.position?.start.offset ?? -1] !== "[" &&
      node.children?.length === 1 &&
      label !== undefined &&
      label.value === node.url
    ) {
      label.value = readSegment(target.uri.split("/").at(-1) ?? "").name || target.uri;
    }
    node.type = "copyLabel";
    node.data = {
      hName: "span",
      hProperties: { dataMeridianLink: node.url ?? "" },
    };
  }
  const childInline =
    inInline ||
    node.type === "paragraph" ||
    node.type === "heading" ||
    node.type === "tableCell" ||
    node.type === "strong" ||
    node.type === "emphasis" ||
    node.type === "delete" ||
    node.type === "link" ||
    node.type === "copyLabel";
  for (const child of node.children ?? []) prepareCopyAst(child, source, childInline);
}
type CopyAst = {
  type: string;
  url?: string;
  value?: string;
  position?: { start: { offset?: number }; end?: { offset?: number } };
  meta?: string;
  data?: { hName?: string; hProperties?: Record<string, string> };
  children?: CopyAst[];
};
