import { numberedView } from "@meridian/agent-edit";
import type { placeMedia } from "@meridian-flow/runtime/gateway";
import sharp from "sharp";
import { expect, it } from "vitest";
import { createNoopEventSink } from "../../domains/observability/index.js";
import type { WebSnapshot } from "../../domains/runtime/ports/web.js";
import { createInMemoryObjectStore } from "../../domains/storage/index.js";
import { createContextMediaResolver } from "../runtime-host/media-resolver.js";
import { createWebContent } from "./content.js";

const snapshot = (markdown: string): WebSnapshot => ({
  source: {
    url: "https://example.org/text",
    finalUrl: "https://example.org/text",
    title: "Fixture",
    readAs: "main",
    readAt: "2026-12-01T12:00:00.000Z",
  },
  markdown,
});

it("round-trips a chat snapshot with original GFM, and pages by section, range and find", async () => {
  const web = createWebContent(createInMemoryObjectStore(), numberedView);
  const table =
    "| Passage | Source |\n| --- | --- |\n| Example | https://example.org/Some_(Path)?A=%3a&b=2 |";
  const document = snapshot(
    `# Opening\n\nFirst paragraph.\n\n## Table\n\n${table}\n\n## Long\n\n${"body ".repeat(7000)}`,
  );
  const url = "https://example.org/text";
  await web.put("chat", url, "main", document);
  const stored = await web.get("chat", url, "main");
  expect(stored).toEqual(document);
  expect(await web.get("other-chat", url, "main")).toBeNull();
  expect(await web.get("chat", url, "whole")).toBeNull();
  if (!stored) throw new Error("Missing snapshot");

  expect(web.page(stored, {})).toMatchObject({
    kind: "page",
    outline: true,
    text: expect.stringContaining("section: table"),
  });
  expect(web.page(stored, { section: "table" })).toMatchObject({
    kind: "page",
    outline: false,
    text: expect.stringContaining(table),
  });
  expect(web.page(stored, { range: [3, 4] })).toMatchObject({
    kind: "page",
    text: expect.stringContaining(table),
  });
  expect(web.page(stored, { find: "Some_(Path)" })).toMatchObject({
    kind: "page",
    text: expect.stringContaining(table),
  });
  expect(web.page(stored, { section: "not-there" }).kind).toBe("invalid_selection");
  expect(web.page(snapshot(table), {})).toMatchObject({ kind: "page", text: table });
});

const model = {
  wire: "anthropic",
  inputModalities: ["text", "image", "pdf"],
  contextWindow: 200_000,
} satisfies Parameters<typeof placeMedia>[0];

const url = "https://example.org/file";
const file = (mime: string, bytes: Uint8Array) => ({
  kind: "file" as const,
  mediaType: mime,
  bytes,
  finalUrl: url,
  attempts: [],
});

function onePagePdf() {
  const text = "BT /F1 14 Tf 20 40 Td (https://example.net/p?Q=%3a#fragment) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [6 0 R] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Annot /Subtype /Link /Rect [10 10 30 30] /A << /S /URI /URI (https://example.net/annotated) >> >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const at = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

it("keeps a native PDF chat copy, discovers text and annotation URLs, and falls back to text over cap", async () => {
  const objects = createInMemoryObjectStore();
  const web = createWebContent(objects, numberedView);
  const fetched = file("application/pdf", onePagePdf());
  const { result, addresses } = await web.file("reader", url, fetched, model, {});
  expect(result).toMatchObject({
    kind: "file",
    given: "media",
    pageCount: 1,
    media: {
      ref: { kind: "web", url },
      chatCopy: { key: expect.stringMatching(/^chat-media\/reader\//) },
    },
  });
  if (result.kind !== "file" || !result.media) throw new Error("No PDF chat copy");
  expect(await objects.get(result.media.chatCopy.key)).toMatchObject({
    ok: true,
    value: { mimeType: "application/pdf", bytes: fetched.bytes },
  });
  expect(addresses).toEqual(["https://example.net/p?Q=%3a", "https://example.net/annotated"]);
  const fallback = await web.file("reader", url, fetched, { ...model, contextWindow: 1_000 }, {});
  expect(fallback.result).toMatchObject({
    kind: "file",
    given: "text",
    pageCount: 1,
    text: expect.stringContaining("Figures are not included."),
  });
});

it("converts AVIF to WebP and projects the chat copy through the existing media resolver", async () => {
  const objects = createInMemoryObjectStore();
  const bytes = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 20, g: 20, b: 20 } },
  })
    .avif()
    .toBuffer();
  const web = createWebContent(objects, numberedView);
  const { result } = await web.file("reader", url, file("image/avif", bytes), model, {});
  if (result.kind !== "file" || !result.media) throw new Error("No AVIF chat copy");
  const resolver = createContextMediaResolver({
    fileAccess: {
      authorize: async () => {
        throw new Error("No document grant for a web copy");
      },
    },
    identities: {
      lookupDocument: async () => null,
      lookupUpload: async () => null,
      lookupDocuments: async () => [],
      existingDocumentIds: async () => new Set(),
    },
    availability: {
      held: async () => null,
      placed: async () => {
        throw new Error("No placement for a web copy");
      },
    },
    objects,
    eventSink: createNoopEventSink(),
  });
  const media = await resolver.resolve(
    { projectId: "project", threadId: "reader", actorUserId: "writer" },
    result.media,
    { startMs: Date.now(), lengthSeconds: 60 },
  );
  expect(media?.preview?.mediaType).toBe("image/webp");
  const source = await media?.source("preview", "bytes");
  const type =
    source && "data" in source && (await sharp(Buffer.from(source.data, "base64")).metadata());
  expect(type).toMatchObject({ format: "webp" });
});
