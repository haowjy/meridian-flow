import {
  hiddenEntry,
  mountMode,
  searchableProsePath,
  visibleMountedPath,
} from "@meridian/contracts/address";
import {
  canonicalLeaf,
  classifyFiletype,
  documentFilenameAt,
  type ParsedDocumentFilename,
  renderFilename,
  type SourceOwnerHandle,
  sourceAddress,
  sourceMount,
} from "@meridian/contracts/protocol";
import type { DocumentId, ThreadId } from "@meridian/contracts/runtime";
import { compareCatalogSiblings, LIVE } from "@meridian/project-tree";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import type {
  CollabDomain,
  DocumentCreationAggregate,
  DocumentLinkScopes,
  EffectiveDocumentReader,
  EffectiveReadVersion,
  MarkdownDocumentStore,
  SyncError,
} from "../../../collab/index.js";
import { createDocumentCreationAggregate, DocumentSyncError } from "../../../collab/index.js";
import { type FileDestination, sourceDestination } from "../../../file-policy/index.js";
import type { TreeView } from "../../../tree/index.js";
import { syncFault, writeOriginOf } from "../../context/collab-document-sync.js";
import { joinPath, splitPath } from "../../context/paths.js";
import {
  createResultAwareCommandExecutor,
  type ResultAwareCommandExecutor,
} from "../../context/result-aware-command-executor.js";
import type {
  AdapterContextWriteResult,
  AdapterFault,
  AdapterFileEntry,
  AdapterFileRef,
  AdapterGrepFile,
  AdapterGrepResult,
  ContextEnsureTrackedOptions,
  ContextSchemeAdapter,
  ContextTreeAdapter,
  SchemeCapabilities,
  TreeCommandInput,
  TreeReadInput,
} from "../../ports/context-adapter.js";
import { schemeCapabilities } from "../../ports/context-adapter.js";
import type { ContextCommandTransaction } from "../../ports/context-command-transaction.js";
import type { ContextCopyAdapter } from "../../ports/context-copy.js";
import type { ContextDocument, ContextDocumentStore } from "../../ports/context-document-store.js";
import type {
  ContextListOptions,
  ContextOverwriteOptions,
  ContextScheme,
  ContextWriteBinaryOptions,
  ContextWriteOptions,
  GrepQuery,
  GrepShowing,
  ThreadContextView,
  WriteProvenance,
} from "../../ports/context-port.js";
import { createContextFsCopyAdapter } from "./copy-adapter.js";
import { binaryTrackedWriteFault } from "./create-target.js";
import { fileRefOf } from "./file-ref.js";
import { type GrepRead, scanDocuments } from "./grep-scan.js";
import { type ContextPlacement, type CreatePlacement, createPlacement } from "./placement.js";
import { actorOf, type SourceTree, type TreeWriteTarget, viewOfDraft } from "./tree-writes.js";

function parseDocumentPath(
  scheme: ContextScheme,
  path: string,
): Result<(ParsedDocumentFilename & { dir: string[] }) | null, AdapterFault> {
  const { dir, filename } = splitPath(path);
  if (!filename) return Ok(null);
  const parsed = documentFilenameAt(sourceAddress(scheme, path));
  return parsed.ok ? Ok({ dir, ...parsed.value }) : Err(parsed.error);
}

export interface ContextFSDeps {
  links: Pick<DocumentLinkScopes, "within" | "prepare">;
  store: ContextDocumentStore;
  writes: SourceTree;
  userId: string;
  documentSync: MarkdownDocumentStore &
    Pick<CollabDomain, "refreshDocumentProjection" | "documentDerivations"> &
    Pick<
      EffectiveDocumentReader,
      | "writeWorkCreatedContent"
      | "readEffectiveSearchBlocks"
      | "readEffectiveSearchBlocksMany"
      | "readEffectiveMarkdown"
      | "readStoredGrepTexts"
      | "readStoredWordCounts"
      | "readCommentSummaries"
    >;
  documentCreation?: DocumentCreationAggregate;
  commandTransaction?: ContextCommandTransaction;
  scheme: ContextScheme;
  holder: { projectId: string; authority?: SourceOwnerHandle };
  placement: ContextPlacement;
  mountedMode?: "read" | "edit";
  projectId?: string;
  threadView?: ThreadContextView;
}

/**
 * Store-backed file tree for project and work context schemes.
 *
 * Content lives in Loro rooms: the tree is the project's list (read through the store's views,
 * written by records made at the call), and read/write content flows through the collab domain.
 * A create, move or delete runs in one command transaction: under the list owner's write key.
 */
export class ContextFS implements ContextSchemeAdapter {
  readonly name: string;
  readonly capabilities: SchemeCapabilities;

  readonly mountedMode?: "read" | "edit";
  readonly projectId?: string;
  private readonly links: ContextFSDeps["links"];
  private readonly store: ContextDocumentStore;
  private readonly writes: SourceTree;
  private readonly documentSync: ContextFSDeps["documentSync"];
  private readonly commandExecutor: ResultAwareCommandExecutor<AdapterFault>;
  private readonly placement: CreatePlacement;
  private readonly readView?: ThreadContextView;
  private readonly scheme: ContextScheme;
  private readonly holder: ContextFSDeps["holder"];

  readonly tree: ContextTreeAdapter = {
    sourceId: () => this.store.listId(),
    command: (input) => this.treeCommand(input),
    read: (input) => this.treeRead(input),
  };
  readonly copy: ContextCopyAdapter;

  constructor(deps: ContextFSDeps) {
    this.links = deps.links;
    this.mountedMode = deps.mountedMode;
    this.projectId = deps.projectId;
    this.capabilities =
      deps.mountedMode === "read"
        ? { ...schemeCapabilities(deps.scheme), writable: false }
        : schemeCapabilities(deps.scheme);
    this.store = deps.store;
    this.writes = deps.writes;
    this.documentSync = deps.documentSync;
    const documentCreation = deps.documentCreation ?? createDocumentCreationAggregate({});
    this.commandExecutor = createResultAwareCommandExecutor({
      transaction: deps.commandTransaction ?? {
        run: (operation) => deps.store.transaction(() => operation({ draft: null })),
      },
      serializeThroughCallbacks: true,
    });
    this.readView = deps.threadView;
    this.scheme = deps.scheme;
    this.holder = deps.holder;
    this.name = deps.scheme;
    this.placement = createPlacement(deps.placement, {
      scheme: deps.scheme,
      tree: deps.writes,
      executor: this.commandExecutor,
      documentSync: deps.documentSync,
    });
    this.copy = createContextFsCopyAdapter({
      store: deps.store,
      ...(deps.mountedMode ? { visiblePath: visibleMountedPath } : {}),
      writes: deps.writes,
      userId: deps.userId,
      documentCreation,
      documentSync: deps.documentSync,
      holderUri: (path) => this.holderUri(path),
      folderUri: (path) => sourceAddress(this.scheme, path, this.holder.authority).normalized,
    });
  }

  private readTreeView(): TreeView {
    return this.placement.readView(this.readView?.version);
  }

  private async findDocumentAt(view: TreeView, path: string): Promise<ContextDocument | null> {
    const found = await this.store.resolveDocumentAt(view, path);
    return found.kind === "found" ? found.node : null;
  }

  async stat(path: string): Promise<Result<AdapterFileRef | null, AdapterFault>> {
    const parsed = parseDocumentPath(this.scheme, path);
    if (!parsed.ok) return parsed;
    const view = this.readTreeView();
    const doc = parsed.value ? await this.findDocumentAt(view, path) : null;
    if (!doc || !parsed.value) return Ok(null);

    return fileRefOf(doc, joinPath(parsed.value.dir.join("/"), doc.segment));
  }

  async read(
    path: string,
  ): Promise<Result<{ content: string; documentId?: string } | null, AdapterFault>> {
    const parsed = parseDocumentPath(this.scheme, path);
    if (!parsed.ok) return parsed;
    const view = this.readTreeView();
    const doc = parsed.value ? await this.findDocumentAt(view, path) : null;
    if (!doc) return Ok(null);
    if (doc.fileType !== null) {
      return {
        ok: false,
        error: { code: "io_error", message: `Cannot read binary file as markdown: ${path}` },
      };
    }

    const read = await this.readVisibleMarkdown(doc.id);
    if (!read.ok) return { ok: false, error: syncFault(read.error) };
    return Ok({ content: read.value, documentId: doc.id });
  }

  async write(
    path: string,
    content: string,
    options?: ContextOverwriteOptions,
  ): Promise<Result<AdapterContextWriteResult, AdapterFault>> {
    const parsed = parseDocumentPath(this.scheme, path);
    if (!parsed.ok) return parsed;
    if (!parsed.value) return Err({ code: "not_found" });
    return this.placement.run(options?.origin, async (_target, view) => {
      const id = options?.documentId ?? (await this.findDocumentAt(view, path))?.id;
      if (!id) return Err({ code: "not_found" });
      const [located, sourceId] = await Promise.all([
        this.store.findDocumentById(view, id),
        this.store.existingTreeListId(),
      ]);
      if (!located) return Err({ code: "not_found" });
      const existing = located.document;
      if (existing.fileType !== null || classifyFiletype(existing.filetype).kind !== "tracked")
        return Err(binaryTrackedWriteFault(path));
      try {
        const { markdown } = await this.documentSync.writeDocument({
          documentId: existing.id as DocumentId,
          markdown: content,
          origin: writeOriginOf(options?.origin),
          ...(options?.origin && "threadId" in options.origin
            ? { threadId: options.origin.threadId as ThreadId }
            : {}),
          view,
        });
        return Ok({
          documentId: existing.id,
          markdown,
          path: located.listId === sourceId ? located.path : null,
        });
      } catch (error) {
        if (error instanceof DocumentSyncError) return Err(syncFault(error.syncError));
        throw error;
      }
    });
  }

  private holderUri(path: string): string {
    const { dir, filename } = splitPath(path);
    return sourceAddress(
      this.scheme,
      joinPath(dir.join("/"), canonicalLeaf(filename)),
      this.holder.authority,
    ).normalized;
  }

  createTrackedDocument(
    path: string,
    markdown: string,
    options?: ContextWriteOptions,
  ): Promise<Result<{ documentId: string; path: string }, AdapterFault>> {
    return this.placement.createTrackedDocument(path, markdown, options);
  }

  async locateDocument(documentId: string) {
    const sourceId = await this.store.existingTreeListId();
    if (!sourceId) return Ok(null);
    const located = await this.store.findDocumentById(this.readTreeView(), documentId);
    if (
      !located ||
      located.listId !== sourceId ||
      (this.mountedMode && !visibleMountedPath(located.path))
    )
      return Ok(null);
    return Ok({
      documentId: located.document.id,
      path: located.path,
      name: located.document.segment,
    });
  }

  ensureTrackedDocument(
    path: string,
    options?: ContextEnsureTrackedOptions,
  ): Promise<Result<{ documentId: string; created: boolean; path: string }, AdapterFault>> {
    return this.placement.ensureTracked(path, options);
  }

  writeBinary(
    path: string,
    options: ContextWriteBinaryOptions,
  ): Promise<
    Result<{ documentId: string; placement: "live" | "draft"; path: string }, AdapterFault>
  > {
    return this.placement.writeBinary(path, options);
  }

  async list(
    path: string,
    options?: ContextListOptions,
  ): Promise<Result<AdapterFileEntry[], AdapterFault>> {
    const view = this.readTreeView();
    const folder = await this.store.resolveFolderAt(view, path);
    if (folder.kind === "not_found") return Err({ code: "not_found" });
    const folderId = folder.node?.id ?? null;

    const [folders, documents] = await Promise.all([
      this.store.listFolders(view, folderId),
      this.store.listDocuments(view, folderId),
    ]);

    const wordCounts = options?.wordCounts
      ? await this.documentSync.readStoredWordCounts(
          documents
            .filter((doc) => doc.fileType === null && !hiddenEntry(joinPath(path, doc.segment)))
            .map((doc) => doc.id as DocumentId),
        )
      : new Map<string, number>();
    const siblings = [
      ...folders.map((folder) => ({
        order: {
          kind: "folder" as const,
          name: folder.name,
          rank: folder.rank,
          entryId: folder.id,
        },
        folder,
      })),
      ...documents.map((document) => ({
        order: {
          kind: "file" as const,
          name: renderFilename(document.name, document.extension),
          rank: document.rank,
          entryId: document.id,
        },
        document,
      })),
    ].sort((left, right) => compareCatalogSiblings(left.order, right.order));
    const entries: AdapterFileEntry[] = [];
    for (const sibling of siblings) {
      if ("folder" in sibling) {
        const child = joinPath(path, sibling.folder.segment);
        if (this.mountedMode && !visibleMountedPath(child)) continue;
        entries.push({
          path: child,
          kind: "directory",
          folderId: sibling.folder.id,
        });
        continue;
      }
      const doc = sibling.document;
      if (this.mountedMode && !visibleMountedPath(joinPath(path, doc.segment))) continue;
      const ref = fileRefOf(doc, joinPath(path, doc.segment));
      if (!ref.ok) return ref;
      const file = ref.value;
      entries.push({
        path: joinPath(path, doc.segment),
        kind: "file",
        documentId: doc.id,
        sizeBytes: doc.sizeBytes ?? undefined,
        updatedAt: doc.updatedAt,
        ...(file.kind === "tracked"
          ? {
              editable: true as const,
              filetype: file.filetype,
              schemaType: file.schemaType,
              ...(wordCounts.has(doc.id as DocumentId)
                ? { wordCount: wordCounts.get(doc.id as DocumentId) }
                : {}),
            }
          : {
              editable: false as const,
              fileType: file.fileType,
              mimeType: file.mimeType,
            }),
      });
    }
    return Ok(entries);
  }

  async grep(query: GrepQuery): Promise<Result<AdapterGrepResult, AdapterFault>> {
    const prefix = query.path?.replace(/\/+$/, "") ?? "";
    const { folders, documents } = await this.store.listTree(this.readTreeView());
    const folderPaths = new Map<string | null, string | null>([[null, ""]]);
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const folderPath = (id: string | null): string | null => {
      const known = folderPaths.get(id);
      if (known !== undefined) return known;
      const folder = byId.get(id as string);
      const parent = folder ? folderPath(folder.parentId) : null;
      const path = folder && parent !== null ? joinPath(parent, folder.segment) : null;
      folderPaths.set(id, path);
      return path;
    };
    const filetypeById = new Map(documents.map((doc) => [doc.id, doc.filetype]));
    const inScope = documents
      .flatMap((document) => {
        if (document.fileType !== null) return [];
        const folder = folderPath(document.folderId);
        if (folder === null) return [];
        const path = joinPath(folder, document.segment);
        if (this.mountedMode && !visibleMountedPath(path)) return [];
        const inPrefix = !prefix || path === prefix || path.startsWith(`${prefix}/`);
        return inPrefix && searchableProsePath(path) && (!query.glob || query.glob(path))
          ? [{ id: document.id, path }]
          : [];
      })
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    // Access is decided before anything is matched or counted: neither the hits nor the total
    // may reveal a document the caller can't read.
    const access = await query.readable(inScope.map(({ id }) => id));
    const searchable = inScope.filter(({ id }) => access.has(id));
    const first = searchable[0];
    if (!first) return Ok({ files: [], totalFiles: 0, exact: true });

    const viewOf = (documentId: string) =>
      this.threadView(access.get(documentId)?.destination) ?? { destination: "live" as const };
    const stored = async (ids: string[]) => {
      const groups = new Map<string, string[]>();
      for (const id of ids) {
        const key = JSON.stringify(viewOf(id));
        groups.set(key, [...(groups.get(key) ?? []), id]);
      }
      const texts = await Promise.all(
        [...groups.values()].map((group) =>
          this.documentSync.readStoredGrepTexts({
            ...viewOf(group[0] as string),
            documentIds: group as DocumentId[],
          }),
        ),
      );
      return new Map<string, string>(texts.flatMap((read) => [...read]));
    };
    return this.links.within(
      {
        documentId: first.id,
        documentIds: searchable.map(({ id }) => id),
        ...(this.readView ? { viewer: { threadId: this.readView.threadId } } : {}),
      },
      async () => {
        const readSearchBatch = this.documentSync.readEffectiveSearchBlocksMany;
        const scanned = await scanDocuments({
          documents: searchable,
          stored,
          matcher: query.matcher,
          mode: query.mode,
          headLimit: query.headLimit,
          signal: query.signal,
          readBatch: readSearchBatch
            ? async (documentIds) => {
                const batch = await readSearchBatch(
                  documentIds.map((documentId) => ({
                    ...viewOf(documentId),
                    documentId: documentId as DocumentId,
                    filetype: filetypeById.get(documentId) ?? null,
                  })),
                );
                const mapped = new Map<
                  string,
                  { ok: true; value: GrepRead<GrepShowing> } | { ok: false; error: AdapterFault }
                >();
                for (const [documentId, read] of batch) {
                  if (!read.ok) {
                    mapped.set(documentId, { ok: false, error: syncFault(read.error) });
                    continue;
                  }
                  const { blocks, holder, revision, locate, observe } = read.value;
                  mapped.set(
                    documentId,
                    Ok({
                      blocks,
                      revision,
                      locate,
                      ...(observe ? { observe } : {}),
                      shownOf: ({ blocks: passageBlocks }) => {
                        const passages = passageBlocks.map((block) => blocks[block]?.links ?? []);
                        return holder.uri && passages.some((facts) => facts.length > 0)
                          ? { holderUri: holder.uri, view: holder.view, passages }
                          : undefined;
                      },
                    }),
                  );
                }
                return mapped;
              }
            : undefined,
          read: async (documentId) => {
            const read = await this.readGrepBlocks(documentId, viewOf(documentId));
            return read.ok ? read : { ok: false, error: syncFault(read.error) };
          },
        });
        if (!scanned.ok) return scanned;
        const { hits, totalFiles, exact, stopped } = scanned.value;
        const files = hits.map(
          ({ document, match, matchCount, revision, shown, observe }): AdapterGrepFile => ({
            path: document.path,
            documentId: document.id,
            revision,
            readonly: !this.capabilities.writable || access.get(document.id)?.level !== "edit",
            matches: query.mode === "content" && match ? match.matches : [],
            ...(query.mode === "files_with_matches" ? {} : { matchCount }),
            ...(shown ? { shown } : {}),
            ...(observe ? { observe } : {}),
          }),
        );
        return Ok({ files, totalFiles, exact, ...(stopped ? { stopped } : {}) });
      },
    );
  }

  private threadView(
    decided?: FileDestination,
  ): ({ threadId: ThreadId } & EffectiveReadVersion) | null {
    const view = this.readView;
    if (!view) return null;
    const reader = { threadId: view.threadId as ThreadId };
    if (this.mountedMode === "read") return { ...reader, destination: "live" };
    const at =
      decided ??
      view.destination ??
      sourceDestination(view.writeMode, mountMode(sourceMount(this.scheme)), view.draftOwner);
    return (decided || view.version !== "live") && at.kind === "draft"
      ? { ...reader, destination: "draft", draft: at.draftId }
      : { ...reader, destination: "live" };
  }

  private async readVisibleMarkdown(documentId: string): Promise<Result<string, SyncError>> {
    const view = this.threadView();
    if (view) {
      const read = await this.documentSync.readEffectiveMarkdown({
        ...view,
        documentId: documentId as DocumentId,
      });
      return read.ok ? Ok(read.value.content) : read;
    }
    return this.documentSync.readAsMarkdown(documentId);
  }

  private async readGrepBlocks(
    documentId: string,
    view: { threadId?: ThreadId } & EffectiveReadVersion,
  ): Promise<{ ok: true; value: GrepRead<GrepShowing> } | { ok: false; error: SyncError }> {
    const read = await this.documentSync.readEffectiveSearchBlocks({
      ...view,
      documentId: documentId as DocumentId,
    });
    if (!read.ok) return read;
    const { blocks, holder, revision, locate, observe } = read.value;
    return Ok({
      blocks,
      revision,
      locate,
      ...(observe ? { observe } : {}),
      shownOf: ({ blocks: passageBlocks }) => {
        const passages = passageBlocks.map((block) => blocks[block]?.links ?? []);
        return holder.uri && passages.some((facts) => facts.length > 0)
          ? { holderUri: holder.uri, view: holder.view, passages }
          : undefined;
      },
    });
  }

  private async inTreeCommand<T>(
    input: { origin?: WriteProvenance; drafted?: boolean },
    write: (target: TreeWriteTarget) => Promise<Result<T, AdapterFault>>,
  ): Promise<Result<T, AdapterFault>> {
    const actor = actorOf(input.origin);
    if (!input.drafted) return this.commandExecutor.run(() => write({ view: LIVE, actor }));
    const owner = this.placement.draftOwner;
    if (!owner) return Err({ code: "permission_denied" });
    return this.commandExecutor.runInDraft(owner, (draft) =>
      write({ view: viewOfDraft(draft.id), actor }),
    );
  }

  private async treeCommand<T>(input: TreeCommandInput<T>): Promise<Result<T, AdapterFault>> {
    return this.inTreeCommand(input, async (target) => {
      const result = await this.writes.run(target, input.make, input.checkClosedOwners);
      await input.afterWrite?.(result, { view: target.view });
      return Ok(result);
    });
  }

  private async treeRead<T>(input: TreeReadInput<T>): Promise<Result<T, AdapterFault>> {
    const shown = this.placement.readView(input.version ?? this.readView?.version);
    return Ok(
      await this.writes.read(shown.kind === "live" ? LIVE : viewOfDraft(shown.draftId), input.read),
    );
  }
}
