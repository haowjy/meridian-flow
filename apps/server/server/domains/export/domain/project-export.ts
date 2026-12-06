import { posix } from "node:path";
import {
  type DocumentId,
  EXPORT_MARKER_FILENAME,
  type ExportMarker,
  type ExportOutsideArea,
  type ProjectExportOptions,
  type ProjectExportPreview,
  readStoredDocumentProperties,
  type UserId,
} from "@meridian/contracts";
import { isReservedCommentPath, parseToolAddress } from "@meridian/contracts/address";
import { parseCommentMarkdown, updateCommentFrontmatter } from "@meridian/markup/comments";
import { portableName } from "../../../shared/zip-paths.js";
import { streamZipEntries, type ZipEntry, zipTooLarge } from "../../../shared/zip-stream.js";
import { exportFilename } from "../../context/index.js";
import type { FileAccess } from "../../file-policy/index.js";
import { type ObjectStorePort, objectStoreKeyFromStorageUrl } from "../../storage/index.js";
import type { ExportDocumentReader, ExportedCommentQuote } from "../ports/export-documents.js";
import type { ExportDocument, ExportSnapshotStore } from "../ports/export-snapshot.js";
import { buildExportLayout } from "./export-layout.js";
import { ExportLinkScope } from "./export-link-scope.js";

export class ExportReadError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "storage_invalid"
      | "storage_unavailable"
      | "document_unavailable"
      | "too_large",
    message: string,
  ) {
    super(message);
    this.name = "ExportReadError";
  }
}

export function createProjectExport(deps: {
  snapshot: ExportSnapshotStore;
  pendingDocuments: { count(projectId: string, accountId: string): Promise<number> };
  documents: ExportDocumentReader;
  files: Pick<FileAccess, "listAccess">;
  objects: Pick<ObjectStorePort, "getStream">;
}) {
  async function createScope(projectId: string, accountId: string, options: ProjectExportOptions) {
    const {
      documents: inventory,
      folders,
      sources,
      settlements,
    } = await deps.snapshot.read(projectId, accountId);
    const access = await deps.files.listAccess(
      { accountId: accountId as UserId },
      inventory.map((doc) => doc.id as DocumentId),
    );
    const documents = inventory.filter((doc) => access.has(doc.id as DocumentId));
    const { paths, roots, folderPaths, emptyFolders, hasWorks } = buildExportLayout(
      documents,
      options,
      sources,
      folders,
    );
    const addresses = new Map(folderPaths);
    for (const doc of documents) {
      const path = paths.get(doc.id);
      if (path) addresses.set(doc.uri, path);
    }
    const uris = new Map(documents.map((doc) => [doc.id, doc.uri]));
    const byId = new Map(documents.map((doc) => [doc.id, doc]));
    function lookup(documentId: string) {
      const document = byId.get(documentId);
      if (!document) throw new ExportReadError("not_found", "Document is not available for export");
      return document;
    }
    async function spell(document: ExportDocument) {
      let excludedLinks = 0;
      const outsideCounts = { scratch: 0, uploads: 0, user: 0, deleted: 0 };
      const documentId = document.id;
      const result = await deps.documents.readForExport(
        documentId,
        (links) =>
          new ExportLinkScope(
            documentId,
            links,
            paths,
            uris,
            addresses,
            roots,
            settlements,
            (address) => {
              excludedLinks++;
              const parsed = address ? parseToolAddress(address) : null;
              const mount = parsed?.mount.kind;
              outsideCounts[
                mount === "scratch" || mount === "uploads"
                  ? mount
                  : mount === "home"
                    ? "user"
                    : "deleted"
              ]++;
            },
          ),
      );
      if (!result.ok)
        throw new ExportReadError("document_unavailable", "Document could not be read for export");
      return {
        text: result.value,
        excludedLinks,
        outsideCounts,
        commentQuotes: result.commentQuotes,
      };
    }
    const idByPath = new Map([...paths].map(([id, path]) => [path, id]));
    function resolveChapterIdForComment(commentPath: string, content: string): string | undefined {
      const href = parseCommentMarkdown(content).chapterLink?.href;
      if (!href) return undefined;
      const raw = href.split(/[?#]/, 1)[0] ?? "";
      let decoded: string;
      try {
        decoded = decodeURIComponent(raw);
      } catch {
        return undefined;
      }
      const resolved = decoded.startsWith("/")
        ? posix.normalize(decoded).replace(/^\/+/, "")
        : posix.normalize(posix.join(posix.dirname(commentPath), decoded));
      return idByPath.get(resolved);
    }
    async function read(
      documentId: string,
      liveQuotesByChapter?: Map<string, ReadonlyMap<string, ExportedCommentQuote>>,
    ): Promise<{
      chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
      filename: string;
      excludedLinks: number;
    }> {
      const document = lookup(documentId);
      const exportPath = paths.get(documentId);
      const filename =
        exportPath?.split("/").at(-1) ??
        exportFilename(document.name, document.extension, document.fileType);
      if (document.storageUrl) {
        const key = objectStoreKeyFromStorageUrl(document.storageUrl);
        if (!key) throw new ExportReadError("storage_invalid", "Invalid document storage URL");
        const result = await deps.objects.getStream(key);
        if (!result.ok)
          throw new ExportReadError(
            result.error.code === "not_found" ? "not_found" : "storage_unavailable",
            result.error.message,
          );
        return { chunks: result.value.stream, filename, excludedLinks: 0 };
      }
      const { text, excludedLinks, commentQuotes } = await spell(document);
      if (commentQuotes?.size && liveQuotesByChapter) {
        liveQuotesByChapter.set(document.id, commentQuotes);
      }
      const properties = readStoredDocumentProperties(document.metadata);
      const frontmatter =
        document.fileType === "markdown" && properties
          ? `---\n${properties.text}${properties.text.endsWith("\n") ? "" : "\n"}---\n`
          : "";
      let content = frontmatter + text;
      if (
        document.fileType === "markdown" &&
        exportPath &&
        isReservedCommentPath(exportPath) &&
        liveQuotesByChapter?.size
      ) {
        const ownerChapterId = resolveChapterIdForComment(exportPath, content);
        const liveQuote = ownerChapterId
          ? liveQuotesByChapter.get(ownerChapterId)?.get(document.id)
          : undefined;
        if (liveQuote) {
          content = updateCommentFrontmatter(content, {
            quote: liveQuote.quote,
            prefix: liveQuote.prefix ?? null,
            suffix: liveQuote.suffix ?? null,
            quoteLength: liveQuote.quoteLength ?? null,
          });
        }
      }
      return {
        filename,
        excludedLinks,
        chunks: [new TextEncoder().encode(content)],
      };
    }
    function stream(projectName: string) {
      const root = portableName(projectName);
      const encoder = new TextEncoder();
      return streamZipEntries(
        (async function* (): AsyncGenerator<ZipEntry> {
          let excludedLinks = 0;
          const missing: string[] = [];
          const liveQuotesByChapter = new Map<string, ReadonlyMap<string, ExportedCommentQuote>>();
          const ordinaryEntries: Array<[string, string]> = [];
          const commentEntries: Array<[string, string]> = [];
          for (const entry of paths) {
            if (isReservedCommentPath(entry[1])) commentEntries.push(entry);
            else ordinaryEntries.push(entry);
          }
          for (const [id, path] of [...ordinaryEntries, ...commentEntries]) {
            let opened: Awaited<ReturnType<typeof read>>;
            try {
              opened = await read(id, liveQuotesByChapter);
            } catch (error) {
              if (!(error instanceof ExportReadError && error.code === "not_found")) throw error;
              missing.push(path);
              continue;
            }
            excludedLinks += opened.excludedLinks;
            yield { name: `${root}/${path}`, chunks: opened.chunks };
          }
          if (missing.length)
            yield {
              name: `${root}/Missing files.txt`,
              chunks: [
                encoder.encode(
                  `These files could not be read from storage and are not in this export:\n\n${missing.join("\n")}\n`,
                ),
              ],
            };
          for (const path of emptyFolders) yield { name: `${root}/${path}/` };
          yield {
            name: `${root}/${EXPORT_MARKER_FILENAME}`,
            chunks: [
              encoder.encode(
                JSON.stringify(
                  { formatVersion: 2, works: hasWorks, excludedLinks } satisfies ExportMarker,
                  null,
                  2,
                ),
              ),
            ],
          };
        })(),
      );
    }
    async function summarize(signal?: AbortSignal) {
      let count = 0;
      const byArea = { scratch: 0, uploads: 0, user: 0, deleted: 0 };
      for (const id of paths.keys()) {
        signal?.throwIfAborted();
        const document = lookup(id);
        if (document.storageUrl) continue;
        const file = await spell(document);
        count += file.excludedLinks;
        for (const area of Object.keys(byArea) as ExportOutsideArea[])
          byArea[area] += file.outsideCounts[area];
      }
      return { count, byArea };
    }
    let storedBytes = 0;
    for (const id of paths.keys()) storedBytes += byId.get(id)?.sizeBytes ?? 0;
    function refusal() {
      return zipTooLarge(storedBytes, paths.size + emptyFolders.length + 2)
        ? "This project exceeds the size or file count one ZIP can hold. Turn off scratch or uploads in the export options, or export in parts."
        : undefined;
    }
    return { paths, read, stream, summarize, refusal };
  }
  return {
    createScope,
    async preview(
      projectId: string,
      accountId: string,
      options: ProjectExportOptions,
      signal?: AbortSignal,
    ): Promise<ProjectExportPreview> {
      const scope = await createScope(projectId, accountId, options);
      signal?.throwIfAborted();
      const [outsideLinks, pendingDocuments] = await Promise.all([
        scope.summarize(signal),
        deps.pendingDocuments.count(projectId, accountId),
      ]);
      return { outsideLinks, pendingDocuments, refusal: scope.refusal() };
    },
    async download(
      projectId: string,
      accountId: string,
      projectName: string,
      options: ProjectExportOptions,
    ) {
      const scope = await createScope(projectId, accountId, options);
      const refusal = scope.refusal();
      if (refusal) throw new ExportReadError("too_large", refusal);
      return scope.stream(projectName);
    },
  };
}
export type ProjectExport = ReturnType<typeof createProjectExport>;
