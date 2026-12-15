import type { ConvertEpubOptions, ConvertedEpub } from "../epub/types.js";
import { createProcessPool, WorkerPoolError } from "../process-pool.js";
import { CONVERSION_LIMITS, ConversionRefused } from "./limits.js";
import type { PdfReference } from "./pdf-markdown.js";

export type ConversionJob =
  | { kind: "epub" | "pdf" | "pdf-pages" | "pdf-reference"; bytes: Uint8Array }
  | { kind: "epub-book"; bytes: Uint8Array; options: ConvertEpubOptions };
export type ConversionReply =
  | { markdown: string }
  | { book: ConvertedEpub }
  | { pages: number }
  | { reference: PdfReference }
  | { refused: { reason: ConversionRefused["reason"]; message: string } }
  | { failed: string };

const pool = createProcessPool<ConversionJob, ConversionReply>({
  entry: new URL("./conversion-worker.ts", import.meta.url),
  size: 2,
  retireAfter: (_job, reply) => "refused" in reply && reply.refused.reason === "too_large",
});

async function run(job: ConversionJob): Promise<ConversionReply> {
  try {
    return await pool.run(job, CONVERSION_LIMITS.timeMs);
  } catch (error) {
    if (!(error instanceof WorkerPoolError) || error.reason === "unavailable") throw error;
    throw error.reason === "timeout"
      ? new ConversionRefused("timeout", "The conversion took too long.")
      : new ConversionRefused("too_large", "The file needs more memory than a conversion may use.");
  }
}

function unwrap<T extends ConversionReply>(reply: ConversionReply, key: keyof T): T[keyof T] {
  if ("refused" in reply) throw new ConversionRefused(reply.refused.reason, reply.refused.message);
  if ("failed" in reply) throw new Error(reply.failed);
  return (reply as T)[key];
}

export async function convertToMarkdown(
  source: "epub" | "pdf",
  bytes: Uint8Array,
): Promise<string> {
  return unwrap<{ markdown: string }>(await run({ kind: source, bytes }), "markdown");
}

/** Unpacks an EPUB into its TOC tree, chapters and images, off the server's event loop. */
export async function convertEpub(
  bytes: Uint8Array,
  options: ConvertEpubOptions,
): Promise<ConvertedEpub> {
  return unwrap<{ book: ConvertedEpub }>(await run({ kind: "epub-book", bytes, options }), "book");
}

export async function countPdfPages(bytes: Uint8Array): Promise<number> {
  return unwrap<{ pages: number }>(await run({ kind: "pdf-pages", bytes }), "pages");
}

export async function extractPdfReference(bytes: Uint8Array): Promise<PdfReference> {
  return unwrap<{ reference: PdfReference }>(
    await run({ kind: "pdf-reference", bytes }),
    "reference",
  );
}
