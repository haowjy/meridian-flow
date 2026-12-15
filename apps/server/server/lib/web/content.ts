import { createHash } from "node:crypto";
import {
  type DocumentView,
  formatDocumentFile,
  readStaticMarkdown,
} from "@meridian/agent-edit/integration";
import type {
  ImageDimensions,
  StoredWebMediaPart,
  WebFetchResult,
} from "@meridian/contracts/threads";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { placeMedia } from "@meridian-flow/runtime/gateway";
import { PREVIEW_MIME_TYPE, saveImagePreview } from "../../domains/file-intake/image-preview.js";
import { countPdfPages, extractPdfReference } from "../../domains/file-intake/text/convert.js";
import { ConversionRefused } from "../../domains/file-intake/text/limits.js";
import type { WebContentPort, WebSelection, WebSnapshot } from "../../domains/runtime/ports/web.js";
import {
  chatMediaPrefix,
  type ObjectStorePort,
  previewObjectKey,
} from "../../domains/storage/index.js";

const OUTLINE_FIRST_CHARS = 30_000;
const OPENING_CHARS = 4_000;
const PDF_TEXT_NOTE = "This is extracted PDF text. Figures are not included.";
const schema = buildDocumentSchema();
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const snapshotKey = (threadId: string, url: string, view: string) =>
  `${chatMediaPrefix(threadId)}web/${hash(`${view}\0${url}`)}.md`;

// The header and body are stored together: a selector must never see one fetch's
// header with another fetch's Markdown after overlapping refreshes.
function encodeSnapshot(snapshot: WebSnapshot) {
  const { markdown, ...header } = snapshot;
  return encoder.encode(`${JSON.stringify(header)}\n${markdown}`);
}

function decodeSnapshot(bytes: Uint8Array): WebSnapshot {
  const raw = decoder.decode(bytes);
  const newline = raw.indexOf("\n");
  return { ...JSON.parse(raw.slice(0, newline)), markdown: raw.slice(newline + 1) };
}

function readPage(
  view: DocumentView,
  snapshot: WebSnapshot,
  selection: WebSelection,
): WebFetchResult {
  const { markdown } = snapshot;
  const url = "source" in snapshot ? snapshot.source.url : snapshot.file.url;
  const outline =
    markdown.length > OUTLINE_FIRST_CHARS &&
    selection.section === undefined &&
    selection.range === undefined &&
    selection.find === undefined;
  const { result } = readStaticMarkdown(
    { schema, view },
    markdown,
    {
      path: formatDocumentFile({
        filePath: "web-snapshot",
        ...(selection.section ? { fragment: selection.section } : {}),
      }),
      documentId: hash(url),
      ...(selection.range ? { in: selection.range } : {}),
      ...(outline ? { format: "outline" } : {}),
    },
    {
      ...(selection.find ? { find: selection.find } : {}),
      ...(outline ? { openingChars: OPENING_CHARS } : {}),
    },
  );
  if (result.status !== "success")
    return {
      kind: "invalid_selection",
      message: result.message ?? "That selection could not be read.",
    };
  const blocks = result.read?.documentBlocks ?? 0;
  const items = result.blocks?.flatMap(({ items }) => items) ?? [];
  const selected = outline || selection.section || selection.range || selection.find;
  const text = selected
    ? items
        .map(({ body, number, section }) =>
          section ? `Block ${number} · section: ${section}\n${body}` : `Block ${number}\n${body}`,
        )
        .join("\n\n")
    : markdown;
  let resultText = outline
    ? `${blocks} blocks. Use section, range, or find to read more.\n\n${text}`
    : text;
  if (result.read?.truncated || resultText.length > OUTLINE_FIRST_CHARS)
    resultText = `${resultText.slice(0, OUTLINE_FIRST_CHARS)}\n\n[Text limit reached. Use a smaller range or find.]`;
  return "source" in snapshot
    ? { kind: "page", ...snapshot.source, text: resultText, outline, blocks }
    : { ...snapshot.file, text: `${PDF_TEXT_NOTE}\n\n${resultText}`, outline, blocks };
}

export function createWebContent(
  objects: ObjectStorePort,
  documentView: DocumentView,
): WebContentPort {
  return {
    async get(threadId, url, view) {
      const object = await objects.get(snapshotKey(threadId, url, view));
      if (object.ok) return decodeSnapshot(object.value.bytes);
      if (object.error.code !== "not_found")
        throw new Error(`Web snapshot read failed: ${object.error.code}`);
      return null;
    },
    async put(threadId, url, view, snapshot) {
      const stored = await objects.put(
        snapshotKey(threadId, url, view),
        encodeSnapshot(snapshot),
        "text/markdown",
      );
      if (!stored.ok) throw new Error(`Web snapshot write failed: ${stored.error.code}`);
    },
    page: (snapshot, selection) => readPage(documentView, snapshot, selection),
    async file(threadId, url, file, model, selection) {
      const { mediaType, bytes, finalUrl } = file;
      const name = file.filename || new URL(finalUrl).pathname.split("/").pop() || "Web file";
      const facts = {
        kind: "file" as const,
        url,
        finalUrl,
        name,
        mediaType,
        sizeBytes: bytes.length,
      };
      const canView = (candidate = { mediaType, sizeBytes: bytes.length }, pages?: number) =>
        model !== undefined &&
        placeMedia(model, {
          ...candidate,
          inToolResult: true,
          ...(pages === undefined ? {} : { pages }),
        }).transport !== "none";
      const store = async () => {
        const key = `${chatMediaPrefix(threadId)}web/media/${hash(bytes)}`;
        const object = await objects.put(key, bytes, mediaType);
        if (!object.ok) throw new Error(`Web media copy failed: ${object.error.code}`);
        return { key, storageUrl: object.value.storageUrl };
      };
      const mediaResult = (
        key: string,
        extra?: {
          pageCount?: number;
          dimensions?: ImageDimensions | null;
          previewDimensions?: ImageDimensions | null;
        },
      ) => {
        const pageCount = extra?.pageCount;
        const sized = { ...facts, ...(pageCount === undefined ? {} : { pageCount }) };
        const media: StoredWebMediaPart = {
          type: "media",
          ref: { kind: "web", url },
          mediaType,
          sizeBytes: bytes.length,
          name,
          chatCopy: { key },
          ...(pageCount === undefined ? {} : { pageCount }),
          ...(extra?.dimensions ? { dimensions: extra.dimensions } : {}),
          ...(extra?.previewDimensions ? { previewDimensions: extra.previewDimensions } : {}),
        };
        return { ...sized, given: "media" as const, media };
      };
      if (mediaType === "application/pdf") {
        const { key } = await store();
        const pdf = await extractPdfReference(bytes).catch((error: unknown) => {
          if (!(error instanceof ConversionRefused)) throw error;
          return error;
        });
        const selecting = selection.section || selection.range || selection.find;
        if (pdf instanceof ConversionRefused) {
          // A text extraction fault (e.g. a slow image-only scan) need not rule out native PDF.
          if (!selecting && canView() && pdf.reason === "timeout") {
            const pages = await countPdfPages(bytes).catch((error: unknown) => {
              if (error instanceof ConversionRefused) return null;
              throw error;
            });
            if (pages !== null && canView(undefined, pages))
              return { result: mediaResult(key, { pageCount: pages }), addresses: [] };
          }
          return {
            result: {
              ...facts,
              given: "description",
              text: `${pdf.message} Figures are not included.`,
            },
            addresses: [],
          };
        }
        const snapshot: WebSnapshot | undefined = pdf.markdown
          ? {
              file: { ...facts, pageCount: pdf.pages, given: "text" },
              markdown: pdf.markdown,
            }
          : undefined;
        const result =
          !selecting && canView(undefined, pdf.pages)
            ? mediaResult(key, { pageCount: pdf.pages })
            : snapshot
              ? readPage(documentView, snapshot, selection)
              : {
                  ...facts,
                  pageCount: pdf.pages,
                  given: "description" as const,
                  text: "No PDF text could be extracted. Figures are not included.",
                };
        return { result, snapshot, addresses: pdf.addresses };
      }
      if (mediaType.startsWith("image/")) {
        const { key, storageUrl } = await store();
        if (!model?.inputModalities.includes("image"))
          return {
            result: { ...facts, given: "description", text: "This model can't view images." },
            addresses: [],
          };
        const preview = await saveImagePreview({ objectStore: objects, storageUrl, bytes });
        const dims = {
          dimensions: preview.dimensions,
          previewDimensions: preview.previewDimensions,
        };
        if (canView()) return { result: mediaResult(key, dims), addresses: [] };
        if (preview.hasPreview) {
          const head = await objects.readHead(previewObjectKey(key), 0);
          if (!head.ok) throw new Error(`Web image preview read failed: ${head.error.code}`);
          if (canView({ mediaType: PREVIEW_MIME_TYPE, sizeBytes: head.value.sizeBytes }))
            return { result: mediaResult(key, dims), addresses: [] };
        }
      }
      return {
        result: {
          ...facts,
          given: "description",
          text: "This model can't view images of this kind.",
        },
        addresses: [],
      };
    },
  };
}
