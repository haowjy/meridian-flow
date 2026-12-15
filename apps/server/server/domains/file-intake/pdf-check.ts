const PDF_HEADER = Buffer.from("%PDF-");
const PDF_EOF = Buffer.from("%%EOF");
const PDF_STARTXREF = Buffer.from("startxref");
const PDF_ENDOBJ = Buffer.from("endobj");

// Browsers accept `%PDF-` only within the first 1024 bytes.
const HEADER_SEARCH_BYTES = 1024;

export const PDF_HEAD_CHECK_BYTES = 64 * 1024;

/**
 * Whether a PDF's head looks drawable. When `head` holds the whole file it must also carry the
 * markers a truncated file loses. `%%EOF` may sit anywhere: viewers accept trailing padding.
 */
export function isPdfHeadReadable(head: Uint8Array, sizeBytes: number): boolean {
  const buf = Buffer.from(head.buffer, head.byteOffset, head.byteLength);
  if (sizeBytes <= 0 || buf.subarray(0, HEADER_SEARCH_BYTES).indexOf(PDF_HEADER) === -1)
    return false;
  if (buf.byteLength < sizeBytes) return true;
  return (
    buf.indexOf(PDF_ENDOBJ) !== -1 &&
    buf.lastIndexOf(PDF_STARTXREF) !== -1 &&
    buf.lastIndexOf(PDF_EOF) !== -1
  );
}
