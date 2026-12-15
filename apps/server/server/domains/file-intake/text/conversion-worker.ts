import { convertEpub } from "../epub/converter.ts";
import { isOutOfMemoryError, serveProcessWorker } from "../process-worker.ts";
import type { ConversionJob, ConversionReply } from "./convert.ts";
import { ConversionRefused } from "./limits.ts";
import { pdfPageCount, pdfReference, pdfToMarkdown } from "./pdf-markdown.ts";

async function convert(job: ConversionJob): Promise<ConversionReply> {
  try {
    if (job.kind === "pdf-reference") return { reference: await pdfReference(job.bytes) };
    if (job.kind === "pdf-pages") return { pages: await pdfPageCount(job.bytes) };
    if (job.kind === "epub-book") return { book: await convertEpub(job.bytes, job.options) };
    if (job.kind === "epub") {
      const book = await convertEpub(job.bytes, { imageFolder: "", textOnly: true });
      return { markdown: book.combinedMarkdown };
    }
    return { markdown: await pdfToMarkdown(job.bytes) };
  } catch (error) {
    if (error instanceof ConversionRefused)
      return { refused: { reason: error.reason, message: error.message } };
    if (isOutOfMemoryError(error))
      return {
        refused: {
          reason: "too_large",
          message: "The file needs more memory than a conversion may use.",
        },
      };
    return { failed: error instanceof Error ? error.message : String(error) };
  }
}

serveProcessWorker<ConversionJob, ConversionReply>(convert);
