import { type CanonicalContextAuthority, canonicalContextUri } from "@meridian/contracts";
import {
  canonicalLeaf,
  classifyFiletype,
  documentFilenameAt,
  type ParsedDocumentFilename,
  renderFilename,
} from "@meridian/contracts/protocol";
import type { DocumentId, ThreadId } from "@meridian/contracts/runtime";
import { compareCatalogSiblings, LIVE } from "@meridian/project-tree";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import { NO_OWNERS, restartsTransaction } from "../../../../shared/tree-owners.js";
import { WorkLifecycleUnavailableError } from "../../../../shared/work-lifecycle-lock.js";
import type {
  BindMarkdownInput,
  CollabDomain,
  DocumentCreationAggregate,
  DocumentLinkScopes,
  EffectiveDocumentReader,
  EffectiveReadVersion,
  MarkdownDocumentStore,
  SyncError,
} from "../../../collab/index.js";
import { createDocumentCreationAggregate } from "../../../collab/index.js";
import { type FileDestination, sourceDestination } from "../../../file-policy/index.js";
import { writeCollabMarkdown } from "../../context/collab-document-sync.js";
import { joinPath, splitPath } from "../../context/paths.js";
import {
  createResultAwareCommandExecutor,
  type ResultAwareCommandExecutor,
} from "../../context/result-aware-command-executor.js";
import type {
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
  ContextScheme,
  ContextWriteBinaryOptions,
  ContextWriteOptions,
  GrepQuery,
  GrepShowing,
  ThreadContextView,
  WriteProvenance,
} from "../../ports/context-port.js";
import { LIVE_TREE, type TreeView } from "../../tree/tree-view.js";
import { LineageScratchUnavailableError } from "../lineage-scratch-lifecycle.js";
import { createContextFsCopyAdapter } from "./copy-adapter.js";
import { binaryTrackedWriteFault, resolveCreateTarget } from "./create-target.js";
import { fileRefOf } from "./file-ref.js";
import { type GrepRead, scanDocuments } from "./grep-scan.js";
import { LiveCreate } from "./live-create.js";
import { type ContextPlacement, type CreatePlacement, createPlacement } from "./placement.js";
import { actorOf, type SourceTree, type TreeWriteTarget, viewOfDraft } from "./tree-writes.js";

function parseDocumentPath(
  scheme: ContextScheme,
  path: string,
): Result<(ParsedDocumentFilename & { dir: string[] }) | null, AdapterFault> {
  const { dir, filename } = splitPath(path);
  if (!filename) return Ok(null);
  const parsed = documentFilenameAt(scheme, path);
  return parsed.ok ? Ok({ dir, ...parsed.value }) : Err(parsed.error);
}

export interface ContextFSDeps {
  links: Pick<DocumentLinkScopes, "within">;
  store: ContextDocumentStore;
  writes: SourceTree;
  userId: string;
  documentSync: MarkdownDocumentStore &
    Pick<CollabDomain, "refreshDocumentProjection"> &
    Pick<
      EffectiveDocumentReader,
      | "writeWorkCreatedContent"
      | "readEffectiveHashlines"
      | "readEffectiveMarkdown"
      | "readStoredGrepTexts"
      | "readStoredWordCounts"
    >;
  documentCreation?: DocumentCreationAggregate;
  commandTransaction?: ContextCommandTransaction;
  scheme: ContextScheme;
  holder: { projectId: string; authority?: CanonicalContextAuthority };
  placement: ContextPlacement;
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

  private readonly links: ContextFSDeps["links"];
  private readonly store: ContextDocumentStore;
  private readonly writes: SourceTree;
  private readonly documentSync: ContextFSDeps["documentSync"];
  private readonly commandExecutor: ResultAwareCommandExecutor<AdapterFault>;
  private readonly placement: CreatePlacement;
  private readonly liveCreate: LiveCreate;
  private readonly readView?: ThreadContextView;
  private readonly scheme: ContextScheme;
  private readonly holder: ContextFSDeps["holder"];

  readonly tree: ContextTreeAdapter = {
    sourceId: () => this.store.contextSourceId(),
    command: (input) => this.treeCommand(input),
    read: (input) => this.treeRead(input),
  };
  readonly copy: ContextCopyAdapter;

  constructor(deps: ContextFSDeps) {
    this.links = deps.links;
    this.capabilities = schemeCapabilities(deps.scheme);
    this.store = deps.store;
    this.writes = deps.writes;
    this.documentSync = deps.documentSync;
    const documentCreation = deps.documentCreation ?? createDocumentCreationAggregate({});
    this.commandExecutor = createResultAwareCommandExecutor({
      transaction: deps.commandTransaction ?? {
        run: (operation) => deps.store.transaction(() => operation({ draft: null })),
      },
      serializeThroughCallbacks: true,
      mapThrownError: (error) =>
        error instanceof LineageScratchUnavailableError
          ? { code: "not_found" }
          : error instanceof WorkLifecycleUnavailableError
            ? {
                code: "context_unavailable",
                reason: `work_${error.state}`,
                workHandle: error.workHandle ?? null,
              }
            : undefined,
    });
    this.readView = deps.threadView;
    this.scheme = deps.scheme;
    this.holder = deps.holder;
    this.name = deps.scheme;
    this.liveCreate = new LiveCreate({
      tree: deps.writes,
      documentSync: deps.documentSync,
      documentCreation,
      syncFault: (error) => this.syncFault(error),
    });
    this.placement = createPlacement(deps.placement, {
      scheme: deps.scheme,
      store: deps.store,
      tree: deps.writes,
      executor: this.commandExecutor,
      liveCreate: this.liveCreate,
    });
    this.copy = createContextFsCopyAdapter({
      store: deps.store,
      writes: deps.writes,
      userId: deps.userId,
      documentCreation,
      documentSync: deps.documentSync,
      holderUri: (path) => this.holderUri(path),
      folderUri: (path) => canonicalContextUri(this.scheme, path, this.holder.authority),
    });
  }

  private syncFault(error: SyncError): AdapterFault {
    switch (error.code) {
      case "not_found":
        return {
          code: "io_error",
          message: `Document not found: ${error.documentId}`,
        };
      case "stale_document":
        return {
          code: "io_error",
          message: `Document changed under the write: ${error.documentId}`,
        };
      case "corrupt_state":
        return { code: "io_error", message: error.message };
    }
  }

  private readTreeView(): Promise<TreeView> {
    return this.placement.readView(this.readView?.version);
  }

  private async findDocumentAt(
    view: TreeView,
    path: string,
  ): Promise<Result<ContextDocument | null, AdapterFault>> {
    const parsed = parseDocumentPath(this.scheme, path);
    if (!parsed.ok || !parsed.value) return Ok(null);
    const found = await this.store.resolveDocumentAt(view, path);
    return Ok(found.kind === "found" ? found.node : null);
  }

  private async findAddressedDocument(
    view: TreeView,
    path: string,
  ): Promise<Result<ContextDocument | null, AdapterFault>> {
    const visible = await this.findDocumentAt(view, path);
    if (!visible.ok || visible.value || view.kind === "live") return visible;
    const physical = await this.findDocumentAt(LIVE_TREE, path);
    if (!physical.ok || !physical.value) return physical;
    return (await this.store.findDocumentById(view, physical.value.id)) ? physical : Ok(null);
  }

  async stat(path: string): Promise<Result<AdapterFileRef | null, AdapterFault>> {
    const parsed = parseDocumentPath(this.scheme, path);
    if (!parsed.ok) return parsed;
    const view = await this.readTreeView();
    const found = await this.findAddressedDocument(view, path);
    if (!found.ok) return found;
    const doc = found.value;
    if (!doc || !parsed.value) return Ok(null);

    return fileRefOf(doc, joinPath(parsed.value.dir.join("/"), doc.segment));
  }

  async read(
    path: string,
  ): Promise<Result<{ content: string; documentId?: string } | null, AdapterFault>> {
    const parsed = parseDocumentPath(this.scheme, path);
    if (!parsed.ok) return parsed;
    const view = await this.readTreeView();
    const found = await this.findAddressedDocument(view, path);
    if (!found.ok) return found;
    const doc = found.value;
    if (!doc) return Ok(null);
    if (doc.fileType !== null) {
      return {
        ok: false,
        error: { code: "io_error", message: `Cannot read binary file as markdown: ${path}` },
      };
    }

    const read = await this.readVisibleMarkdown(doc.id);
    if (!read.ok) return { ok: false, error: this.syncFault(read.error) };
    return Ok({ content: read.value, documentId: doc.id });
  }

  async write(
    path: string,
    content: string,
    options?: ContextWriteOptions,
  ): Promise<Result<{ documentId?: string }, AdapterFault>> {
    const refused = this.placement.refuse("take a whole-file write");
    if (refused) return Err(refused);
    return this.commandExecutor.run(async () => {
      const found = await this.findDocumentAt(LIVE_TREE, path);
      if (!found.ok) return found;
      const existing = found.value;
      if (!existing) return Err({ code: "not_found" });
      if (existing.fileType !== null || classifyFiletype(existing.filetype).kind !== "tracked")
        return Err(binaryTrackedWriteFault(path));
      const actor = options?.origin?.type === "agent" || options?.origin?.type === "human";
      const bound = await this.bind({
        holder: { documentId: existing.id as DocumentId },
        markdown: content,
        ...(actor ? { against: "current" } : {}),
      });
      if (!bound.ok) return bound;
      const write = await writeCollabMarkdown({
        documentSync: this.documentSync,
        documentId: existing.id,
        content: bound.value,
        provenance: options?.origin,
      });
      return write.ok ? Ok({ documentId: existing.id, markdown: write.markdown }) : write;
    });
  }

  private holderUri(path: string): string {
    const { dir, filename } = splitPath(path);
    return canonicalContextUri(
      this.scheme,
      joinPath(dir.join("/"), canonicalLeaf(filename)),
      this.holder.authority,
    );
  }

  private async bind(input: BindMarkdownInput) {
    try {
      return Ok(await this.documentSync.bindMarkdown(input));
    } catch (error) {
      if (restartsTransaction(error)) throw error;
      return Err<AdapterFault>({
        code: "io_error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async createTrackedDocument(
    path: string,
    markdown: string,
    options?: ContextWriteOptions,
  ): Promise<Result<{ documentId: string; path: string }, AdapterFault>> {
    const refused = this.placement.refuse("create a file with text");
    if (refused) return Err(refused);
    const target = resolveCreateTarget(this.scheme, path);
    if (!target.ok) return target;
    const { filetype } = target.value;
    return this.commandExecutor.run(async () => {
      const bound = markdown.length
        ? await this.bind({
            holder: { uri: this.holderUri(path), projectId: this.holder.projectId, filetype },
            markdown,
          })
        : Ok(null);
      if (!bound.ok) return bound;
      const created = await this.liveCreate.atomically(target.value, bound.value, { options });
      return created.ok
        ? Ok({ documentId: created.value.documentId, path: created.value.path })
        : created;
    });
  }

  async locateDocument(documentId: string) {
    const sourceId = await this.store.existingContextSourceId();
    if (!sourceId) return Ok(null);
    const located = await this.store.findDocumentById(await this.readTreeView(), documentId);
    if (!located || located.contextSourceId !== sourceId) return Ok(null);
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
    const view = await this.readTreeView();
    const folder = await this.store.resolveFolderAt(view, path);
    if (folder.kind === "not_found") return Err({ code: "not_found" });
    const folderId = folder.node?.id ?? null;

    const [folders, documents] = await Promise.all([
      this.store.listFolders(view, folderId),
      this.store.listDocuments(view, folderId),
    ]);

    const wordCounts = options?.wordCounts
      ? await this.documentSync.readStoredWordCounts(
          documents.filter((doc) => doc.fileType === null).map((doc) => doc.id as DocumentId),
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
        entries.push({
          path: joinPath(path, sibling.folder.segment),
          kind: "directory",
          folderId: sibling.folder.id,
        });
        continue;
      }
      const doc = sibling.document;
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
    const { folders, documents } = await this.store.listTree(await this.readTreeView());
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
    const inScope = documents
      .flatMap((document) => {
        if (document.fileType !== null) return [];
        const folder = folderPath(document.folderId);
        if (folder === null) return [];
        const path = joinPath(folder, document.segment);
        const inPrefix = !prefix || path === prefix || path.startsWith(`${prefix}/`);
        return inPrefix && (!query.glob || query.glob(path)) ? [{ id: document.id, path }] : [];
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
        const scanned = await scanDocuments({
          documents: searchable,
          stored,
          matcher: query.matcher,
          mode: query.mode,
          headLimit: query.headLimit,
          signal: query.signal,
          read: async (documentId) => {
            const read = await this.readGrepBlocks(documentId, viewOf(documentId));
            return read.ok ? read : { ok: false, error: this.syncFault(read.error) };
          },
        });
        if (!scanned.ok) return scanned;
        const { hits, totalFiles, exact, stopped } = scanned.value;
        const files = hits.map(
          ({ document, match, matchCount, revision, shown }): AdapterGrepFile => ({
            path: document.path,
            documentId: document.id,
            revision,
            readonly: access.get(document.id)?.level !== "edit",
            matches: query.mode === "content" && match ? match.matches : [],
            ...(query.mode === "files_with_matches" ? {} : { matchCount }),
            ...(shown ? { shown } : {}),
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
    const at =
      decided ??
      view.destination ??
      sourceDestination(view.writeMode, this.scheme, view.draftOwner);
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
    const read = await this.documentSync.readEffectiveHashlines({
      ...view,
      documentId: documentId as DocumentId,
    });
    if (!read.ok) return read;
    const { blocks, holder, revision, locate } = read.value;
    return Ok({
      blocks,
      revision,
      locate,
      shownOf: ({ blocks: passageBlocks }) => {
        const passages = passageBlocks.map((block) => blocks[block]?.links ?? []);
        return holder.uri && passages.some((facts) => facts.length > 0)
          ? { holderUri: holder.uri, view: holder.view, passages }
          : undefined;
      },
    });
  }

  private async inTreeCommand<T>(
    input: { origin?: WriteProvenance; drafted?: boolean; fromSourceId: string },
    write: (target: TreeWriteTarget) => Promise<Result<T, AdapterFault>>,
  ): Promise<Result<T, AdapterFault>> {
    const actor = actorOf(input.origin);
    if (!input.drafted)
      return this.commandExecutor.run(() => write({ view: LIVE, actor }), undefined, {
        sourceIds: [input.fromSourceId],
      });
    const owner = this.placement.draftOwner;
    if (!owner) return Err({ code: "permission_denied" });
    return this.commandExecutor.runInDraft(
      owner,
      (draft) => write({ view: viewOfDraft(draft.id), actor }),
      [input.fromSourceId],
    );
  }

  private async treeCommand<T>(input: TreeCommandInput<T>): Promise<Result<T, AdapterFault>> {
    const fromSourceId = await this.store.contextSourceId();
    return this.inTreeCommand({ ...input, fromSourceId }, async (target) => {
      // Under the transaction's locks, so the owners' lifecycles read now are the ones that commit.
      const judge = await (input.owners ?? NO_OWNERS).judge();
      const result = await this.writes.run(target, (scope) => input.make(scope, judge));
      await input.afterWrite?.(result, { view: target.view });
      return Ok(result);
    });
  }

  private async treeRead<T>(input: TreeReadInput<T>): Promise<Result<T, AdapterFault>> {
    const shown = await this.placement.readView(input.version ?? this.readView?.version);
    return Ok(
      await this.writes.read(shown.kind === "live" ? LIVE : viewOfDraft(shown.draftId), input.read),
    );
  }
}
