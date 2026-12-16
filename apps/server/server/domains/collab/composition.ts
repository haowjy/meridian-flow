import type { DocumentView } from "@meridian/agent-edit";
import { LoroDocument } from "@meridian/agent-edit/integration";
import type { DocumentId, DraftId, ProjectId } from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import { loroRoomName } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documents as documentsTable } from "@meridian/database/schema";
import {
  buildDocumentSchema,
  COLLAB_SCHEMA_VERSION,
  packCollabSchemaVersion,
  unpackCollabSchemaVersion,
} from "@meridian/prosemirror-schema";
import { eq } from "drizzle-orm";
import {
  currentDrizzleDb,
  isInDrizzleTransaction,
  requireWriteKeys,
  runOutsideDrizzleTransaction,
} from "../../shared/drizzle-transaction.js";
import { confirmScopedEdits, requireAgentWriteGrant } from "../../shared/edit-confirmation.js";
import type { FileAccess } from "../file-policy/index.js";
import type { NoticePort } from "../notices/index.js";
import {
  createNoopEventSink,
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../observability/index.js";
import type { WorkProjectionMutation } from "../projects/index.js";
import type { DocumentRemovals, TreeListStore } from "../tree/index.js";
import {
  createDocumentLastAddress,
  createDocumentUriResolver,
  createTreeReader,
  writeKeysForLists,
} from "../tree/index.js";
import { type AgentCarets, createAgentEditHost } from "./adapters/agent-edit-host.js";
import {
  createAgentEditObservabilityOptions,
  createDocumentProjectionDiagnostics,
  createReversalNoticeDiagnostics,
} from "./adapters/agent-edit-observability.js";
import { createDrizzleBlockText } from "./adapters/drizzle-block-text.js";
import { createDrizzleCollabLookups } from "./adapters/drizzle-collab-lookups.js";
import { createDrizzleDiscardPurge } from "./adapters/drizzle-discard-purge.js";
import { createDrizzleDocumentProjectionEffects } from "./adapters/drizzle-document-activity.js";
import { createDrizzleDocumentCommands } from "./adapters/drizzle-document-commands.js";
import {
  type AheadRegistrationRecovery,
  createDrizzleDocumentDerivationStore,
} from "./adapters/drizzle-document-derivations.js";
import { createDrizzleDocumentPurgeDisposal } from "./adapters/drizzle-document-purge-disposal.js";
import { createDraftListScopes } from "./adapters/drizzle-draft-list-scopes.js";
import { createDrizzleDraftTreeActors } from "./adapters/drizzle-draft-tree-actors.js";
import {
  createDrizzleDraftTreeState,
  draftFolderIds,
} from "./adapters/drizzle-draft-tree-state.js";
import {
  createDrizzleDraftStore,
  createDrizzleDraftWriteBoundary,
} from "./adapters/drizzle-drafts.js";
import { createDrizzleMarkdownTransaction } from "./adapters/drizzle-markdown-transaction.js";
import { createDrizzleModelEdits } from "./adapters/drizzle-model-edits.js";
import { createDrizzleModelEvidence } from "./adapters/drizzle-model-evidence.js";
import { createDrizzlePress } from "./adapters/drizzle-press.js";
import { createDrizzleTurnInverseService } from "./adapters/drizzle-turn-inverse.js";
import { createDrizzleTurnLiveLineageStore } from "./adapters/drizzle-turn-live-lineage.js";
import { createDrizzleWorkDraftDisposal } from "./adapters/drizzle-work-disposal.js";
import { createDrizzleWorkDraftPendingStore } from "./adapters/drizzle-work-draft-pending.js";
import { createDrizzleWorkDrafts } from "./adapters/drizzle-work-drafts.js";
import { createDrizzleWriteOrdinals } from "./adapters/drizzle-write-ordinals.js";
import { createRoomAheadCollector } from "./adapters/room-ahead-references.js";
import { createUsageEvents } from "./adapters/usage-events.js";
import { createCollabFacade } from "./collab-facade.js";
import type { CollabDomain } from "./contracts.js";
import { createAgentEditRouter } from "./domain/agent-edit-router.js";
import { createAgentEditRuntime } from "./domain/agent-edit-runtime.js";
import { createDocumentCreationAggregate } from "./domain/document-creation.js";
import { createCutReader, createDocumentDerivationService } from "./domain/document-derivations.js";
import {
  scopeAgentEdit,
  scopeEffectiveReader,
  scopeModelEditWrite,
} from "./domain/document-link-scope-doors.js";
import {
  createDocumentWriteHookRunner,
  createProjectionEffectsDocumentWriteHook,
} from "./domain/document-projection-refresher.js";
import { codeFiletypeOf } from "./domain/document-schema-type.js";
import { createDraftReviewIdentity } from "./domain/draft-review-identity.js";
import { createDraftReviewItems } from "./domain/draft-review-items.js";
import { createDrafts } from "./domain/drafts.js";
import { createEffectiveDocumentReader } from "./domain/effective-document-reader.js";
import { createModelDocumentEdits } from "./domain/model-document-edits.js";
import { createModelEditWriter } from "./domain/model-edit-write.js";
import type { AheadRefRegistrar, DocumentLinkScopes } from "./domain/ports/document-link-scope.js";
import { createReversalNoticePort } from "./domain/reversal-notices.js";
import { createTurnLiveLineageReadModel } from "./domain/turn-live-lineage.js";
import { createWorkCreates } from "./domain/work-creates.js";
import { createWorkDraftReviewService } from "./domain/work-draft-review-service.js";
import { createPostgresDocumentRooms, type RoomBounds } from "./rooms/postgres-document-rooms.js";

export type { DocumentWriteHook } from "./contracts.js";

type CollabDomainDeps = {
  documentView: DocumentView;
  db: Database;
  links: DocumentLinkScopes;
  aheadRefs: AheadRefRegistrar;
  eventSink?: EventSink;
  roomBounds?: Partial<RoomBounds>;
  notices: NoticePort;
  workProjectionMutation: WorkProjectionMutation;
  fileAccess: Pick<
    FileAccess,
    "authorize" | "authorizeAt" | "confirmEdit" | "destinationAvailability"
  >;
  aheadRegistrations?: AheadRegistrationRecovery;
  treeLists: TreeListStore;
  removals: DocumentRemovals;
  documentReadHints?: {
    hint(room: DocumentRoom): void;
    stop(): void;
  };
  onMoreDerivations?: () => void;
  agentCarets: AgentCarets;
  onDraftRemoved?(draftId: DraftId): void;
  onLinksChanged?(projectId: ProjectId): void;
};

export function createCollabDomain(deps: CollabDomainDeps): CollabDomain {
  const roomSaved = (room: DocumentRoom) => {
    if (room.kind === "live") derivations.schedule(room.documentId);
    deps.documentReadHints?.hint(room);
  };
  const modelEvidence = createDrizzleModelEvidence(deps.db);
  const schema = buildDocumentSchema();
  const documentLastAddress = createDocumentLastAddress(deps.db);
  const eventSink = deps.eventSink ?? createNoopEventSink();
  const rooms = createPostgresDocumentRooms({
    db: deps.db,
    schema,
    eventSink,
    schemaVersion: packCollabSchemaVersion(COLLAB_SCHEMA_VERSION),
    onSaved: roomSaved,
    collectAheadRefs: createRoomAheadCollector({
      schema,
      lastAddress: documentLastAddress,
      registry: deps.aheadRefs,
      onInvalid: (error) =>
        emitEvent(eventSink, {
          level: "warn",
          source: "collab.room",
          name: "AheadRegistrationFailed",
          payload: unknownToEventPayload(error),
        }),
    }),
    onForkPendingChanged: async (projectId, draftId, inOriginList) => {
      if (inOriginList)
        deps.workProjectionMutation.recountAtCommit(
          projectId,
          await deps.workProjectionMutation.ownersOf({ drafts: [draftId] }),
        );
      else deps.workProjectionMutation.liveChangedUnder([draftId]);
    },
    onForkDeleted: (room) => modelEvidence.forgetFrontiers({ room: loroRoomName(room) }),
    bounds: deps.roomBounds,
  });
  const lookups = createDrizzleCollabLookups(deps.db);
  const readLive = async (documentId: DocumentId) => {
    const filetype = await codeFiletypeOf(lookups.resolveDocumentFiletype, documentId);
    return new LoroDocument(await rooms.read({ kind: "live", documentId }), schema, {}, filetype);
  };
  const roomsEnded = new Set<(documentIds: readonly DocumentId[]) => void>();
  const documentCreation = createDocumentCreationAggregate({
    assertTransaction: () => {
      if (!isInDrizzleTransaction()) throw new Error("Document creation requires a transaction");
    },
  });
  const ordinals = createDrizzleWriteOrdinals(deps.db);
  const removalRecords = deps.removals;
  const workDrafts = createDrafts({
    store: createDrizzleDraftStore(deps.db),
    boundary: createDrizzleDraftWriteBoundary(deps.workProjectionMutation),
  });
  const documentUriResolver = createDocumentUriResolver(deps.db);
  const resolveLastDocumentUri = async (documentId: string, draftId?: DraftId) =>
    (await documentLastAddress(documentId as DocumentId, draftId))?.uri ?? null;
  const projectionEffects = createDrizzleDocumentProjectionEffects(
    deps.db,
    deps.workProjectionMutation,
  );
  const projectionDiagnostics = createDocumentProjectionDiagnostics(deps.eventSink);
  const noticeDiagnostics = createReversalNoticeDiagnostics(deps.eventSink);
  const derivationStore = createDrizzleDocumentDerivationStore(
    deps.db,
    documentLastAddress,
    readLive,
    deps.aheadRegistrations
      ? {
          registry: deps.aheadRegistrations,
          ...(deps.eventSink ? { eventSink: deps.eventSink } : {}),
        }
      : undefined,
    deps.onLinksChanged,
  );
  const derivations = createDocumentDerivationService({
    store: derivationStore,
    readCut: createCutReader({ codec: () => runtime.codec }),
    outsideTransaction: runOutsideDrizzleTransaction,
    onMore: deps.onMoreDerivations,
    deferred: (documentId) => {
      if (!deps.eventSink) return;
      emitEvent(deps.eventSink, {
        level: "debug",
        source: "collab.document_derivation",
        name: "projection_refresh.deferred",
        correlation: { documentId },
        payload: { reason: "stale_cut" },
      });
    },
    failed: (documentId, cause) =>
      projectionDiagnostics.failed({
        documentId,
        source: "collab.document_derivation",
        name: "projection_refresh.failed",
        payload: projectionDiagnostics.payload(cause),
      }),
  });
  const projectionHook = createProjectionEffectsDocumentWriteHook(
    projectionEffects,
    derivations.derive,
  );
  const runDocumentWriteHook = createDocumentWriteHookRunner({
    hook: projectionHook,
    diagnostics: projectionDiagnostics,
  });
  const observability = createAgentEditObservabilityOptions({
    eventSink: deps.eventSink,
  });
  const loroHost = createAgentEditHost({
    db: deps.db,
    rooms,
    carets: deps.agentCarets,
  });
  const runtime = createAgentEditRuntime({
    view: deps.documentView,
    loro: {
      rooms: loroHost.rooms,
      ordinals,
      documentEdits: createModelDocumentEdits({ service: () => turnInverse }),
      authorOfTurn: loroHost.authorOfTurn,
    },
    rooms,
    roomFor: loroHost.roomFor,
    transaction: createDrizzleMarkdownTransaction(deps.db),
    runDocumentWriteHook,
    resolveDocumentFiletype: lookups.resolveDocumentFiletype,
    observability,
    links: deps.links,
    aheadRefs: deps.aheadRefs,
  });
  const projectionRefresher = { refresh: runDocumentWriteHook };

  const workDraftPendingStore = createDrizzleWorkDraftPendingStore(deps.db);
  const agentEditRouter = createAgentEditRouter({ core: runtime.core });
  const agentEdit = scopeAgentEdit(agentEditRouter, deps.links);

  const modelEditWrite = createModelEditWriter({
    core: runtime.core,
    fileAccess: deps.fileAccess,
    enterSeam: async (documentId, owner) => {
      requireWriteKeys(writeKeysForLists([owner]));
      await requireAgentWriteGrant([documentId]);
      await confirmScopedEdits();
    },
  });
  const modelEdits = createDrizzleModelEdits(
    deps.db,
    { write: scopeModelEditWrite(modelEditWrite, deps.links) },
    modelEvidence,
  );

  const turnInverse = createDrizzleTurnInverseService({
    db: deps.db,
    ordinals,
    rooms,
    resolveDocumentUri: documentUriResolver,
    resolveLastDocumentUri,
    refreshDocument: (documentId) => projectionRefresher.refresh({ documentId }),
    workProjection: deps.workProjectionMutation,
    removals: removalRecords,
    fileAccess: deps.fileAccess,
    treeLists: deps.treeLists,
  });
  const treeReader = createTreeReader(deps.db);
  const draftTreeState = createDrizzleDraftTreeState(deps.db, treeReader);
  const reviewItems = createDraftReviewItems({
    tree: draftTreeState,
    text: (draftId, documentIds, lists) =>
      workDraftPendingStore.listDraftTextChanges(draftId, documentIds, lists),
    treeActors: createDrizzleDraftTreeActors(deps.db, deps.treeLists),
  });
  const identity = createDraftReviewIdentity({ drafts: workDrafts, reviewItems });
  const commands = createDrizzleDocumentCommands(deps.db);
  const ownDrafts = createDrizzleWorkDrafts(deps.db, {
    workProjection: deps.workProjectionMutation,
    treeLists: deps.treeLists,
    endRooms: (ended) => rooms.endRooms(ended),
    onDraftRemoved: deps.onDraftRemoved,
  });
  const discardPurge = createDrizzleDiscardPurge(deps.db, {
    workProjection: deps.workProjectionMutation,
    ...(deps.eventSink ? { eventSink: deps.eventSink } : {}),
  });
  const drafts = createWorkDraftReviewService({
    purgeDiscards: async () =>
      (await discardPurge.purge()) +
      (await ownDrafts.purgeDeleted()) +
      (await rooms.retireEmptyForks()),
    reviewItems,
    identity,
    commands,
    resolveThreadTitles: lookups.resolveThreadTitles,
    listScopes: createDraftListScopes(deps.db),
    folderIds: (draftId, lists) => draftFolderIds(deps.db, draftId, lists),
    pending: workDraftPendingStore,
  });
  const effectiveReader = scopeEffectiveReader(
    createEffectiveDocumentReader({
      view: deps.documentView,
      blockText: createDrizzleBlockText(deps.db),
      documents: runtime.markdownDocuments,
      codec: runtime.codec,
      links: deps.links,
    }),
    deps.links,
    createWorkCreates({ documents: runtime.markdownDocuments }),
  );
  const lineageStore = createDrizzleTurnLiveLineageStore(deps.db);
  const usage = createUsageEvents(deps.db, deps.eventSink);
  const lineage = createTurnLiveLineageReadModel({
    store: lineageStore,
    receiptStore: turnInverse,
  });
  const presses = createDrizzlePress(deps.db, {
    workProjection: deps.workProjectionMutation,
    rooms,
    schema,
    treeLists: deps.treeLists,
    onCommitted: async (documentId) => {
      await runDocumentWriteHook({ documentId }, "collab.press");
    },
    usage,
    treeHistory: turnInverse.treeHistory,
    notice: createReversalNoticePort({
      notices: deps.notices,
      resolveLastDocumentUri,
      diagnostics: noticeDiagnostics,
    }),
  });
  return createCollabFacade({
    importBinder: runtime.importBinder,
    lifecycle: {
      dispose: async () => {
        deps.documentReadHints?.stop();
        await rooms.close();
      },
    },
    transport: {
      rooms,
      async documentSchemaVersion(documentId) {
        const [row] = await currentDrizzleDb(deps.db)
          .select({ version: documentsTable.schemaVersion })
          .from(documentsTable)
          .where(eq(documentsTable.id, documentId));
        return row ? unpackCollabSchemaVersion(row.version) : null;
      },
      upgradeDocumentSchema: (documentId) => rooms.ensureUpgraded(documentId),
      onRoomsEnded(listener) {
        roomsEnded.add(listener);
        return () => roomsEnded.delete(listener);
      },
      async roomRemoval(documentId) {
        const removal = (await removalRecords.lookup([documentId])).get(documentId);
        return removal ? { documentId, removal } : null;
      },
    },
    agentEdit: {
      agentEdit: () => agentEdit,
      modelEdits: () => modelEdits,
      modelEvidence: () => modelEvidence,
      treeHistory: () => turnInverse.treeHistory,
    },
    documents: {
      editMarkdownRoom: runtime.markdownDocuments.editMarkdownRoom,
      readMarkdownRoom: runtime.markdownDocuments.readRoom,
      readForExport: runtime.markdownDocuments.readForExport,
      readAsMarkdown: runtime.markdownDocuments.readAsMarkdown,
      readWrittenText: runtime.markdownDocuments.readWrittenText,
      hasBufferedLiveWrites: (documentId) => rooms.hasBufferedWrites({ kind: "live", documentId }),
      readVersionedMarkdown: runtime.markdownDocuments.readVersionedMarkdown,
      seedFromMarkdown: runtime.markdownDocuments.seedFromMarkdown,
      endDocumentRooms: rooms.end,
      encodeSeed: runtime.markdownDocuments.encodeSeed,
      installSeeds: runtime.markdownDocuments.installSeeds,
      writeDocument: runtime.markdownDocuments.writeDocument,
      writeCreatedContent: runtime.markdownDocuments.writeCreatedContent,
      mergeWrittenText: runtime.markdownDocuments.mergeWrittenText,
      bindMarkdown: runtime.linkBinder.bindMarkdown,
      bindCopiedBlocks: runtime.linkBinder.bindCopiedBlocks,
      bindStatic: runtime.linkBinder.bindStatic,
    },
    projections: {
      documentDerivations: derivations,
      refreshDocumentProjection: projectionRefresher.refresh,
    },
    lineage,
    effectiveReader,
    drafts: {
      ...drafts,
      workDrafts: ownDrafts,
      presses,
    },
    draftResolver: {
      drafts: workDrafts,
      workDraftDisposal: createDrizzleWorkDraftDisposal({
        db: deps.db,
        endRooms: (ended) => rooms.endRooms(ended),
        drafts: workDrafts,
        treeLists: deps.treeLists,
      }),
      documentPurgeDisposal: createDrizzleDocumentPurgeDisposal(deps.db, {
        closeRemovedRooms: async (documentIds) => {
          // A Work Restore that committed since makes the document living again: only a
          // removal that still stands ends its rooms. A failed read counts as standing.
          const standing = await removalRecords
            .lookup(documentIds as DocumentId[])
            .catch(() => new Map(documentIds.map((id) => [id, null])));
          const ended = documentIds.filter((id) => standing.has(id));
          if (ended.length > 0) for (const listener of roomsEnded) listener(ended);
        },
      }),
    },
    documentCreation,
  });
}
