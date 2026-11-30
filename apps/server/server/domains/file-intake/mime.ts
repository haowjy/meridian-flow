import { fileTypeFromBuffer } from "file-type";

const TEXT_MIMES = new Set([
  "application/json",
  "application/ld+json",
  "application/markdown",
  "application/toml",
  "application/x-yaml",
  "application/yaml",
  "application/xml",
]);

// Accept only bare MIME type/subtype; parameters would break the signed PUT header
const MIME_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

export function normalizeMime(mimeType: string): string {
  const mime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_TYPE.test(mime) ? mime : "application/octet-stream";
}

export function isTextLikeMime(mime: string): boolean {
  return (
    mime.startsWith("text/") ||
    TEXT_MIMES.has(mime) ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  );
}

// These signatures identify formats whose detector may seek past the upload head.
const MIME_SIGNATURES = [
  { mime: "image/tiff", prefixes: [Buffer.from("II*\0"), Buffer.from("MM\0*")] },
];

export async function sniffMime(bytes: Uint8Array): Promise<string | null> {
  const detected = await fileTypeFromBuffer(bytes);
  if (detected) return isTextLikeMime(detected.mime) ? null : detected.mime;
  for (const { mime, prefixes } of MIME_SIGNATURES) {
    if (prefixes.some((prefix) => prefix.equals(bytes.subarray(0, prefix.length)))) return mime;
  }
  return null;
}
