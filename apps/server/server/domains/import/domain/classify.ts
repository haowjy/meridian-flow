import {
  classifyFiletype,
  type Filetype,
  filetypeForKnownPath,
  splitExtension,
} from "@meridian/contracts/protocol";
import {
  classifyUpload,
  decodeText,
  intakeFilename,
  TRACKED_TEXT_PERFORMANCE_FENCE_BYTES,
} from "../../file-intake/index.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EPUB_MIME = "application/epub+zip";

export async function classify(filename: string, bytes: Uint8Array) {
  if (/\.docx$/i.test(filename)) {
    return importFacts(filename, {
      docx: true,
      filetype: "markdown",
      mimeType: DOCX_MIME,
      keptAsFile: false,
    });
  }
  if (/\.epub$/i.test(filename)) {
    return importFacts(filename, {
      epub: true,
      filetype: "binary",
      mimeType: EPUB_MIME,
      keptAsFile: false,
    });
  }
  const html = /\.html?$/i.test(filename);
  const { fileType, mimeType, sniffed } = html
    ? { fileType: "binary" as const, mimeType: "text/html", sniffed: null }
    : await classifyUpload({ filename, mimeType: "application/octet-stream", bytes });
  const asText = classifyFiletype(fileType).kind === "tracked";
  const declared = filetypeForKnownPath(filename);
  const keptAsFile =
    html ||
    (asText &&
      (bytes.byteLength > TRACKED_TEXT_PERFORMANCE_FENCE_BYTES || decodeText(bytes) === null)) ||
    (!asText && !sniffed && declared !== null && classifyFiletype(declared).kind === "tracked");
  return importFacts(filename, {
    docx: false,
    filetype: keptAsFile && asText ? "binary" : fileType,
    mimeType,
    keptAsFile,
  });
}

/** Names an import file from its classification; a name that can't be parsed keeps the file as is. */
export function importFacts(
  filename: string,
  classified: {
    docx?: boolean;
    epub?: boolean;
    filetype: Filetype;
    mimeType: string;
    keptAsFile: boolean;
  },
) {
  const { mimeType } = classified;
  if (classified.docx) {
    return {
      keptAsFile: false,
      facts: {
        kind: "docx" as const,
        filetype: classified.filetype,
        mimeType,
        name: filename.slice(0, -5),
        extension: "",
      },
    };
  }
  if (classified.epub) {
    return {
      keptAsFile: false,
      facts: {
        kind: "epub" as const,
        filetype: "binary" as const,
        mimeType,
        name: filename.slice(0, -5),
        extension: "",
      },
    };
  }
  let { filetype, keptAsFile } = classified;
  let parsed = intakeFilename(filename, filetype, mimeType);
  if (!parsed.ok) {
    keptAsFile = true;
    filetype = "binary";
    parsed = { ok: true, value: { name: filename, extension: "", filetype: "binary" } };
  }
  const split = splitExtension(filename);
  const { name, extension } =
    keptAsFile && !parsed.value.extension && split.extension ? split : parsed.value;
  const tracked = classifyFiletype(filetype);
  const kind =
    tracked.kind === "tracked" ? (tracked.schemaType === "code" ? "code" : "note") : "binary";
  return { keptAsFile, facts: { kind, filetype, mimeType, name, extension } as const };
}
