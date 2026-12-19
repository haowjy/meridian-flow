import type { FileKind, Filetype } from "@meridian/contracts/protocol";
import { classifyUpload } from "../../file-intake/index.js";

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
  const classified = await classifyUpload({
    filename,
    mimeType: "application/octet-stream",
    bytes,
  });
  return importFacts(filename, {
    docx: false,
    kind: classified.kind,
    name: classified.name,
    extension: classified.extension,
    filetype: classified.fileType,
    mimeType: classified.mimeType,
    keptAsFile: classified.keptAsFile,
  });
}

/** Names an import file from its classification; a name that can't be parsed keeps the file as is. */
export function importFacts(
  filename: string,
  classified: {
    docx?: boolean;
    epub?: boolean;
    kind?: FileKind["kind"];
    name?: string;
    extension?: string;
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
  const kind =
    classified.kind === "text"
      ? ("code" as const)
      : classified.kind === "prose"
        ? ("note" as const)
        : ("binary" as const);
  return {
    keptAsFile: classified.keptAsFile,
    facts: {
      kind,
      filetype: classified.filetype,
      mimeType,
      name: classified.name ?? filename,
      extension: classified.extension ?? "",
    } as const,
  };
}
