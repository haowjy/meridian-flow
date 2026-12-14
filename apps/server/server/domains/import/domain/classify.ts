import {
  classifyFiletype,
  filetypeForKnownPath,
  splitExtension,
} from "@meridian/contracts/protocol";
import {
  classifyUpload,
  decodeText,
  intakeFilename,
  TRACKED_TEXT_PERFORMANCE_FENCE_BYTES,
} from "../../file-intake/index.js";

export async function classify(filename: string, bytes: Uint8Array) {
  if (/\.docx$/i.test(filename)) {
    const name = filename.slice(0, -5);
    return {
      keptAsFile: false,
      facts: {
        kind: "docx" as const,
        filetype: "markdown" as const,
        name,
        extension: "",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    };
  }
  const html = /\.html?$/i.test(filename);
  const { fileType, mimeType, sniffed } = html
    ? { fileType: "binary" as const, mimeType: "text/html", sniffed: null }
    : await classifyUpload({ filename, mimeType: "application/octet-stream", bytes });
  let filetype = fileType;
  const asText = classifyFiletype(filetype).kind === "tracked";
  const declared = filetypeForKnownPath(filename);
  let keptAsFile =
    html ||
    (asText &&
      (bytes.byteLength > TRACKED_TEXT_PERFORMANCE_FENCE_BYTES || decodeText(bytes) === null)) ||
    (!asText && !sniffed && declared !== null && classifyFiletype(declared).kind === "tracked");
  if (keptAsFile && asText) filetype = "binary";
  let parsed = intakeFilename(filename, filetype, mimeType);
  if (!parsed.ok) {
    keptAsFile = true;
    filetype = "binary";
    parsed = { ok: true, value: { name: filename, extension: "", filetype: "binary" } };
  }
  const tracked = classifyFiletype(filetype);
  const kind =
    tracked.kind === "tracked" ? (tracked.schemaType === "code" ? "code" : "note") : "binary";
  const split = splitExtension(filename);
  const named = keptAsFile && !parsed.value.extension && split.extension ? split : {};
  return { keptAsFile, facts: { ...parsed.value, ...named, kind, filetype, mimeType } as const };
}
