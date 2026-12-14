import type { DocumentId, ThreadId } from "@meridian/contracts";
import { hiddenEntry, searchableProsePath } from "@meridian/contracts/address";
import {
  classifyFiletype,
  documentFileTypeFor,
  readSegment,
  splitExtension,
} from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { Err, Ok } from "../../../shared/result.js";
import { type ChatUploadRow, chatUploadUri, loadChatUploadRows } from "../../tree/index.js";
import type { ContextFSDeps } from "../adapters/context-fs/context-fs.js";
import { fileRefOf } from "../adapters/context-fs/file-ref.js";
import {
  type GrepRead,
  type ScanOutcome,
  scanDocuments,
} from "../adapters/context-fs/grep-scan.js";
import { syncFault } from "../context/collab-document-sync.js";
import {
  type AdapterFault,
  type AdapterFileEntry,
  type AdapterGrepFile,
  type ContextSchemeAdapter,
  schemeCapabilities,
} from "../ports/context-adapter.js";
import type { ContextDocument } from "../ports/context-document-store.js";
import type { GrepShowing } from "../ports/context-port.js";

function document(row: ChatUploadRow): ContextDocument {
  const { name, extension } = splitExtension(readSegment(row.path).name);
  return {
    id: row.documentId,
    folderId: null,
    name,
    extension,
    segment: row.path,
    filetype: row.filetype,
    fileType:
      classifyFiletype(row.filetype).kind === "tracked"
        ? null
        : (documentFileTypeFor({
            filetype: row.filetype,
            mimeType: row.mimeType ?? "application/octet-stream",
          }) ?? "binary"),
    storageUrl: row.storageUrl,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    hasPreview: row.hasPreview,
    imageDimensions:
      row.imageWidth !== null && row.imageHeight !== null
        ? { width: row.imageWidth, height: row.imageHeight }
        : null,
    previewDimensions:
      row.previewWidth !== null && row.previewHeight !== null
        ? { width: row.previewWidth, height: row.previewHeight }
        : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function fileRefOfChatUpload(row: ChatUploadRow) {
  return fileRefOf(document(row), row.path);
}

export function createChatUploadsMount(input: {
  db: Database;
  projectId: string;
  chatId: string;
  threadId?: ThreadId;
  documentSync: ContextFSDeps["documentSync"];
  links: ContextFSDeps["links"];
}): ContextSchemeAdapter {
  const { db, projectId, chatId, documentSync, threadId } = input;
  const visible = (row: ChatUploadRow) => !row.hidden && !row.contentPurgedAt;
  const rows = async (path?: string) =>
    (await loadChatUploadRows(db, { projectId, chatId, path })).filter(visible);
  async function byId(id: string) {
    const [row] = await loadChatUploadRows(db, { ids: [id] });
    return row?.projectId === projectId && row.chatId === chatId && visible(row) ? row : null;
  }
  async function at(path: string) {
    return path && !path.includes("/") ? ((await rows(path))[0] ?? null) : null;
  }
  const readOnly = async () => Err({ code: "permission_denied" as const });
  const readVersion = { destination: "live" as const, ...(threadId ? { threadId } : {}) };
  return {
    name: "uploads",
    capabilities: schemeCapabilities("uploads"),
    write: readOnly,
    createTrackedDocument: readOnly,
    ensureTrackedDocument: readOnly,
    writeBinary: readOnly,
    async locateDocument(id) {
      const row = await byId(id);
      return Ok(row ? { documentId: id, path: row.path, name: row.path } : null);
    },
    async stat(path) {
      const row = await at(path);
      return row ? fileRefOfChatUpload(row) : Ok(null);
    },
    async read(path) {
      const row = await at(path);
      if (!row) return Ok(null);
      if (document(row).fileType !== null)
        return Err({ code: "io_error", message: `Cannot read binary file as markdown: ${path}` });
      const read = threadId
        ? await documentSync.readEffectiveMarkdown({ ...readVersion, documentId: row.documentId })
        : await documentSync.readAsMarkdown(row.documentId);
      return read.ok
        ? Ok({
            content: typeof read.value === "string" ? read.value : read.value.content,
            documentId: row.documentId,
          })
        : Err(syncFault(read.error));
    },
    async list(path, options) {
      if (path) return Err({ code: "not_found" });
      const docs = (await rows()).map(document);
      const counts = options?.wordCounts
        ? await documentSync.readStoredWordCounts(
            docs
              .filter((doc) => doc.fileType === null && !hiddenEntry(doc.segment))
              .map((doc) => doc.id as DocumentId),
          )
        : new Map();
      const entries: AdapterFileEntry[] = [];
      for (const doc of docs) {
        const ref = fileRefOf(doc, doc.segment);
        if (!ref.ok) return ref;
        const file = ref.value;
        entries.push({
          kind: "file",
          path: doc.segment,
          documentId: doc.id,
          sizeBytes: doc.sizeBytes ?? undefined,
          updatedAt: doc.updatedAt,
          ...(file.kind === "tracked"
            ? {
                editable: true,
                filetype: file.filetype,
                schemaType: file.schemaType,
                wordCount: counts.get(doc.id),
              }
            : { editable: false, fileType: file.fileType, mimeType: file.mimeType }),
        });
      }
      return Ok(entries);
    },
    async grep(query) {
      const candidates = (await rows()).flatMap((row) =>
        classifyFiletype(row.filetype).kind === "tracked" &&
        (!query.path || query.path === row.path) &&
        searchableProsePath(row.path) &&
        (!query.glob || query.glob(row.path))
          ? [{ id: row.documentId, path: row.path }]
          : [],
      );
      const access = await query.readable(candidates.map(({ id }) => id));
      const searchable = candidates.filter(({ id }) => access.has(id));
      const [first] = searchable;
      if (!first) return Ok({ files: [], totalFiles: 0, exact: true });
      return input.links.within(
        {
          documentId: first.id,
          documentIds: searchable.map(({ id }) => id),
          ...(threadId ? { viewer: { threadId } } : {}),
        },
        async () => {
          const scanned = await scanDocuments({
            documents: searchable,
            stored: (ids) =>
              documentSync.readStoredGrepTexts({
                ...readVersion,
                documentIds: ids as DocumentId[],
              }),
            matcher: query.matcher,
            mode: query.mode,
            headLimit: query.headLimit,
            signal: query.signal,
            read: async (ids) => {
              const batch = await documentSync.readEffectiveSearchBlocksMany(
                ids.map((id) => ({
                  ...readVersion,
                  documentId: id as DocumentId,
                })),
              );
              const mapped = new Map<string, ScanOutcome<GrepRead<GrepShowing>, AdapterFault>>();
              for (const [id, read] of batch) {
                if (!read.ok) {
                  mapped.set(id, Err(syncFault(read.error)));
                  continue;
                }
                const { blocks, holder, locate, revision, observe } = read.value;
                mapped.set(
                  id,
                  Ok({
                    blocks,
                    revision,
                    locate,
                    ...(observe ? { observe } : {}),
                    shownOf: ({ blocks: indices }: { blocks: readonly number[] }) => {
                      const passages = indices.map((index) => blocks[index]?.links ?? []);
                      return holder.uri && passages.some((links) => links.length > 0)
                        ? { holderUri: holder.uri, view: holder.view, passages }
                        : undefined;
                    },
                  }),
                );
              }
              return mapped;
            },
          });
          if (!scanned.ok) return scanned;
          const { hits, stopped, ...summary } = scanned.value;
          return Ok({
            ...summary,
            ...(stopped ? { stopped: true as const } : {}),
            files: hits.map(
              ({ document, match, matchCount, revision, shown, observe }): AdapterGrepFile => ({
                path: document.path,
                documentId: document.id,
                revision,
                readonly: true,
                matches: query.mode === "content" && match ? match.matches : [],
                ...(query.mode === "files_with_matches" ? {} : { matchCount }),
                ...(shown ? { shown } : {}),
                ...(observe ? { observe } : {}),
              }),
            ),
          });
        },
      );
    },
    copySource: {
      async snapshotSource({ id }) {
        const row = await byId(id);
        if (!row) return Err({ code: "not_found" });
        const doc = document(row);
        const binary = doc.fileType !== null;
        return Ok({
          kind: "file",
          path: row.path,
          uri: chatUploadUri(row.chatRef, row.path),
          documentId: row.documentId,
          name: doc.name,
          extension: doc.extension,
          filetype: row.filetype,
          fileType: doc.fileType,
          storageUrl: doc.storageUrl,
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes,
          hasPreview: binary && doc.hasPreview,
          imageDimensions: binary ? (doc.imageDimensions ?? null) : null,
          previewDimensions: binary && doc.hasPreview ? (doc.previewDimensions ?? null) : null,
        });
      },
    },
  };
}
