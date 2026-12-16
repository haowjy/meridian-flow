import { numberedView } from "@meridian/agent-edit";
import {
  agentEditRooms,
  type DocumentEdits,
  type WriteOrdinals,
} from "@meridian/agent-edit/integration";
import type { DraftId, LinkView } from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import {
  createMemoryDocumentRooms,
  type MemoryDocumentRooms,
} from "@meridian/document-model/rooms";
import { shapeSchemaOf } from "@meridian/loro-prosemirror";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import type { DrizzleDb } from "../../../../shared/drizzle-transaction.js";
import { createCollabFacade } from "../../collab-facade.js";
import type { CollabDomain, CollabDrafts, ServerDocumentRooms } from "../../contracts.js";
import { createAgentEditRouter } from "../../domain/agent-edit-router.js";
import { createAgentEditRuntime } from "../../domain/agent-edit-runtime.js";
import { createDocumentCreationAggregate } from "../../domain/document-creation.js";
import { createDocumentWriteHookRunner } from "../../domain/document-projection-refresher.js";
import { createDrafts } from "../../domain/drafts.js";
import { createEffectiveDocumentReader } from "../../domain/effective-document-reader.js";
import { createTurnLiveLineageReadModel } from "../../domain/turn-live-lineage.js";
import { createAgentEditObservabilityOptions } from "../agent-edit-observability.js";
import { SILENT_DOCUMENT_PROJECTION_DIAGNOSTICS } from "../declared-stubs.js";
import {
  createInMemoryDraftStore,
  createInMemoryDraftWriteBoundary,
  type NamedDraft,
} from "./drafts.js";
import {
  createStaticDocumentLinkScopes,
  UNSUPPORTED_AHEAD_REFS,
} from "./static-document-link-scopes.js";

export function createInMemoryCollabDomain(
  namedDraft: NamedDraft = async () => null,
): CollabDomain {
  const resolveDocumentFiletype = async () => null;
  const schema = buildDocumentSchema();
  const memory = createMemoryDocumentRooms(shapeSchemaOf(schema));
  const documentCreation = createDocumentCreationAggregate({});
  const runDocumentWriteHook = createDocumentWriteHookRunner({
    hook: async () => {},
    diagnostics: SILENT_DOCUMENT_PROJECTION_DIAGNOSTICS,
  });
  const links = createStaticDocumentLinkScopes();
  const serverRooms = memoryServerRooms(memory);
  const roomFor = async (documentId: string, view: LinkView): Promise<DocumentRoom> =>
    view.kind === "draft"
      ? { kind: "fork", documentId, draftId: view.draftId as DraftId }
      : { kind: "live", documentId };
  const runtime = createAgentEditRuntime({
    view: numberedView,
    loro: {
      rooms: agentEditRooms(serverRooms, {
        roomFor: (documentId, context) => roomFor(documentId, context.linkView ?? { kind: "live" }),
        transaction: () => null as unknown as DrizzleDb,
        origin: "server:agent",
        recordWrite: async () => {},
        wrote: () => {},
      }),
      ordinals: inMemoryWriteOrdinals(),
      documentEdits: NO_EDIT_HISTORY,
      authorOfTurn: async () => null,
    },
    links,
    aheadRefs: UNSUPPORTED_AHEAD_REFS,
    rooms: memory,
    roomFor,
    transaction: (_label, _documentIds, work) => memory.transaction(work),
    runDocumentWriteHook,
    resolveDocumentFiletype,
    observability: createAgentEditObservabilityOptions({}),
  });
  const drafts = createDrafts({
    store: createInMemoryDraftStore(namedDraft),
    boundary: createInMemoryDraftWriteBoundary(),
  });
  const agentEdit = createAgentEditRouter({ core: runtime.core });
  const projections = { refresh: runDocumentWriteHook };
  const lineage = createTurnLiveLineageReadModel({
    store: IN_MEMORY_TURN_LIVE_LINEAGE,
  });

  return createCollabFacade({
    importBinder: runtime.importBinder,
    lifecycle: { dispose: async () => {} },
    transport: {
      rooms: serverRooms,
      documentSchemaVersion: async () => null,
      upgradeDocumentSchema: async () => null,
      onRoomsEnded: () => () => undefined,
      roomRemoval: async () => null,
    },
    agentEdit: {
      agentEdit: () => agentEdit,
      modelEdits: () => {
        throw new Error("Model edits require the command-backed Postgres adapter");
      },
      modelEvidence: () => {
        throw new Error("Model evidence requires the Postgres adapter");
      },
      treeHistory: () => {
        throw new Error("Tree history requires the receipt-backed Postgres adapter");
      },
    },
    documents: {
      editMarkdownRoom: runtime.markdownDocuments.editMarkdownRoom,
      readMarkdownRoom: runtime.markdownDocuments.readRoom,
      readForExport: runtime.markdownDocuments.readForExport,
      readAsMarkdown: runtime.markdownDocuments.readAsMarkdown,
      readWrittenText: runtime.markdownDocuments.readWrittenText,
      hasBufferedLiveWrites: () => false,
      readVersionedMarkdown: runtime.markdownDocuments.readVersionedMarkdown,
      seedFromMarkdown: runtime.markdownDocuments.seedFromMarkdown,
      async endDocumentRooms() {},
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
      refreshDocumentProjection: projections.refresh,
      documentDerivations: {
        derive: async (documentId) => {
          await projections.refresh({ documentId });
          return { status: "missing" };
        },
        deriveBatch: async (documentIds) => {
          for (const documentId of documentIds) await projections.refresh({ documentId });
        },
        schedule: () => {},
        sweep: async () => 0,
        stop: async () => {},
      },
    },
    lineage,
    effectiveReader: {
      ...createEffectiveDocumentReader({
        view: numberedView,
        blockText: {
          grepTexts: async () => new Map(),
          wordCounts: async () => new Map(),
          properties: async () => new Map(),
          listProperties: async () => [],
          chapterLinkSummaries: async () => ({ fresh: [], staleIds: [] }),
          proseNoteLinks: async () => [],
        },
        documents: runtime.markdownDocuments,
        codec: runtime.codec,
        links,
      }),
      async writeWorkCreatedContent() {
        throw new Error("Work creates need Postgres; the in-memory collab domain has no drafts");
      },
    },
    drafts: createInMemoryDraftStub(),
    draftResolver: {
      drafts,
      workDraftDisposal: {
        withDisposal: (_workId, run) => run(async () => ({ releasedObjects: [], draftIds: [] })),
      },
      documentPurgeDisposal: { settle: async () => "closed" },
    },
    documentCreation,
  });
}

function createInMemoryDraftStub(): CollabDrafts {
  const unsupported = async (): Promise<never> => {
    throw new Error("The press needs Postgres; the in-memory collab domain has no Works");
  };
  return {
    presses: { press: unsupported, undo: unsupported },
    workDrafts: {
      list: async () => [],
      countReadableByWork: async () => new Map(),
      create: unsupported,
      rename: unsupported,
      remove: unsupported,
      restore: unsupported,
      setChatDraft: unsupported,
      purgeDeleted: async () => 0,
    },
    draftReview: {
      async purgeDiscards() {
        return 0;
      },
      async list() {
        return [];
      },
      async listItems() {
        return { items: [], folders: [], lists: [], threadTitles: new Map() };
      },
      async pendingDocumentCount() {
        return 0;
      },
      async draftsChangingDocument() {
        return [];
      },
      async items({ draft }) {
        return { draftId: draft, items: [] };
      },
      async resolveItem() {
        return null;
      },
      async resolveItemInDraft() {
        return null;
      },
      async lookupCommand() {
        return { kind: "none" };
      },
      async awaitCommand() {
        return { kind: "none" };
      },
    },
  };
}

const IN_MEMORY_TURN_LIVE_LINEAGE = {
  async listEditedDocumentIdsForTurn(): Promise<{ documentId: DocumentId; scope: "live" }[]> {
    return [];
  },
  async listFolderTargetsForTurn() {
    return [];
  },
  async placesOf() {
    return new Map();
  },
  async listTreeAddressesForTurn() {
    return [];
  },
};

function inMemoryWriteOrdinals(): WriteOrdinals {
  const next = new Map<string, number>();
  return {
    async reserveWriteOrdinal(documentId, threadId) {
      const key = `${documentId}\0${threadId}`;
      const ordinal = (next.get(key) ?? 0) + 1;
      next.set(key, ordinal);
      return ordinal;
    },
  };
}

const NO_EDIT_HISTORY: DocumentEdits = {
  read: async () => ({ status: "invalid_write", message: "This host has no edit history." }),
  execute: async () => ({ status: "invalid_write", message: "This host has no edit history." }),
};

function memoryServerRooms(memory: MemoryDocumentRooms): ServerDocumentRooms {
  return {
    read: memory.read,
    readMany: memory.readMany,
    sync: memory.sync,
    write: memory.write,
    commit: (_tx, room, batch, origin) =>
      memory.transaction((tx) => memory.commit(tx, room, batch, origin)),
    seed: (_tx, room, snapshots) => memory.transaction((tx) => memory.seed(tx, room, snapshots)),
    subscribe: memory.subscribe,
    subscribeSaved: memory.subscribeSaved,
    flush: memory.flush,
    loaded: memory.loaded,
    unload: memory.unload,
    close: memory.close,
  };
}
