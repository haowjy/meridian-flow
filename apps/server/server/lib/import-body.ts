import type { H3Event } from "nitro/h3";
import { IMPORT_LIMITS, ImportError } from "../domains/import/index.js";

export async function readBoundedBody(
  event: Pick<H3Event, "req">,
  maxBytes: number,
  code: "manifest_too_large" | "import_request_too_large",
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () => new ImportError(413, code, { limit: maxBytes });
  const declared = Number(event.req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  const body = event.req.body;
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw new ImportError(408, "import_busy");
      const { done, value } = await reader.read();
      if (done) {
        if (signal?.aborted) throw new ImportError(408, "import_busy");
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", abort);
  }
  const joined = Buffer.concat(chunks, total);
  return new Uint8Array(joined.buffer as ArrayBuffer, joined.byteOffset, joined.byteLength);
}

export async function readImportManifest(
  event: Pick<H3Event, "req">,
  signal?: AbortSignal,
): Promise<unknown> {
  const bytes = await readBoundedBody(
    event,
    IMPORT_LIMITS.manifestBytes,
    "manifest_too_large",
    signal,
  );
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new ImportError(400, "manifest_invalid");
  }
}
