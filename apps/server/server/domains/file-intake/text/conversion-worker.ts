import { parentPort } from "node:worker_threads";
import type { ConversionJob, ConversionReply } from "./convert.ts";
import { epubToMarkdown } from "./epub-markdown.ts";
import { ConversionRefused } from "./limits.ts";
import { pdfPageCount, pdfReference, pdfToMarkdown } from "./pdf-markdown.ts";

async function convert(job: ConversionJob): Promise<ConversionReply> {
  try {
    if (job.kind === "pdf-reference") return { reference: await pdfReference(job.bytes) };
    if (job.kind === "pdf-pages") return { pages: await pdfPageCount(job.bytes) };
    return { markdown: await (job.kind === "epub" ? epubToMarkdown : pdfToMarkdown)(job.bytes) };
  } catch (error) {
    if (error instanceof ConversionRefused)
      return { refused: { reason: error.reason, message: error.message } };
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

parentPort?.on("message", async ({ id, input }: { id: number; input: ConversionJob }) => {
  parentPort?.postMessage({ id, reply: await convert(input) });
});
