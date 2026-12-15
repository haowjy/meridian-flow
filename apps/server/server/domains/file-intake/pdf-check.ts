const PDF_HEADER = Buffer.from("%PDF-");
const PDF_EOF = Buffer.from("%%EOF");
const PDF_STARTXREF = Buffer.from("startxref");
const PDF_ENDOBJ = Buffer.from("endobj");

// ISO 32000-1 requires `%PDF-` in the first 1024 bytes and `%%EOF` in the last 1024 bytes.
const HEADER_SEARCH_BYTES = 1024;
const TRAILER_SEARCH_BYTES = 1024;

export const PDF_HEAD_CHECK_BYTES = 64 * 1024;

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function hasPdfHeader(head: Uint8Array): boolean {
  if (head.byteLength < PDF_HEADER.byteLength) return false;
  const slice = asBuffer(head.subarray(0, HEADER_SEARCH_BYTES));
  return slice.indexOf(PDF_HEADER) !== -1;
}

/**
 * Checks whether a PDF's head bytes look like a readable PDF without downloading large files.
 * When `head` holds the entire file, also verifies required end-of-file structure markers.
 */
export function isPdfHeadReadable(head: Uint8Array, sizeBytes: number): boolean {
  if (sizeBytes <= 0 || !hasPdfHeader(head)) return false;
  if (head.byteLength < sizeBytes) return true;
  const buf = asBuffer(head);
  const tailStart = Math.max(0, buf.byteLength - TRAILER_SEARCH_BYTES);
  if (buf.indexOf(PDF_EOF, tailStart) === -1) return false;
  if (buf.lastIndexOf(PDF_STARTXREF) === -1) return false;
  if (buf.indexOf(PDF_ENDOBJ) === -1) return false;
  return true;
}
