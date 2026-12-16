import type { DocumentId } from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import {
  createFrameReader,
  type DocumentRoom,
  decodeLoroControl,
  decodeLoroJoinAuth,
  docUpdateFrames,
  encodeLoroControl,
  encodeLoroJoinExtra,
  freshBatchId,
  LORO_CONTROL_CRDT,
  LORO_JOIN_ERROR,
  LORO_ROOM_ERROR,
  type LoroJoinExtra,
  loroRoomName,
  parseLoroRoomName,
  type TreeListRef,
  WS_CLOSE,
} from "@meridian/contracts/protocol";
import type { UserId } from "@meridian/contracts/runtime";
import { CorruptDocBytesError, EnvelopeError, HistoryCutoffError } from "@meridian/document-model";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import {
  COLLAB_SCHEMA_VERSION,
  type CollabSchemaVersion,
  headAdmitsClient,
  parseCollabSchemaVersion,
  serverServesHead,
} from "@meridian/prosemirror-schema";
import {
  CrdtType,
  encode,
  type HexString,
  type JoinRequest,
  MessageType,
  type Permission,
  type ProtocolMessage,
  UpdateStatusCode,
} from "loro-protocol";
import {
  documentAccessKey,
  draftAccessKey,
  type FileAccess,
  type FileAccessChanges,
  type FileFacts,
  type FileTarget,
  fileAccessChangeKey,
  isFileAccessDenied,
  memberAccessKey,
  mountAccessKey,
  ownerAccessKey,
  projectAccessKey,
} from "../domains/file-policy/index.js";
import {
  type EventSink,
  emitEvent,
  errorMessageOf,
  runWithEventCorrelation,
  unknownToEventPayload,
} from "../domains/observability/index.js";
import type { PresenceRelay } from "./loro-presence.js";
import type { TreeRooms } from "./loro-tree-rooms.js";
import { createRoomAccessIndex, type RoomRegistration } from "./room-access.js";

type LoroGatewayServices = {
  fileAccess: Pick<FileAccess, "authorize" | "historyAccess">;
  fileAccessChanges: Pick<FileAccessChanges, "subscribe">;
  rooms: Pick<DocumentRooms<unknown>, "sync" | "write" | "subscribe" | "subscribeSaved">;
  trees: Pick<TreeRooms, "open" | "sync" | "write" | "subscribe" | "dispose">;
  documents: {
    roomRemoval(documentId: DocumentId): Promise<{ documentId: DocumentId } | null>;
    schemaVersion(documentId: DocumentId): Promise<CollabSchemaVersion | null>;
    upgradeSchema(documentId: DocumentId): Promise<CollabSchemaVersion | null>;
    onRoomsEnded(listener: (documentIds: readonly DocumentId[]) => void): () => void;
  };
  eventSink: EventSink;
  presence: PresenceRelay;
};

export type LoroGatewayPeer = {
  userId: UserId;
  traceId: string;
  send(data: Uint8Array): void;
  close(code: number, reason: string): void;
};

type Joined = {
  documentId: DocumentId | null;
  permission: Permission;
  write(batch: Uint8Array): Promise<void>;
  held: { batch: Uint8Array }[] | null;
  completeJoin?: (version: Uint8Array) => Promise<void>;
  unsubscribe(): void;
  registration: RoomRegistration;
};

export type LoroGatewayConnection = {
  readonly id: string;
  readonly peer: LoroGatewayPeer;
  readonly joined: Map<string, Joined>;
  read: (data: Uint8Array) => ProtocolMessage | null;
  queue: Promise<void>;
  closed: boolean;
};

type JoinRefusal = (typeof LORO_JOIN_ERROR)[keyof typeof LORO_JOIN_ERROR];

class JoinRefused extends Error {
  constructor(readonly refusal: JoinRefusal) {
    super(refusal.appCode);
  }
}

type Admission = {
  permission: Permission;
  readOnlyWhy?: ClosedOwnerWhy;
  target: FileTarget;
  accessKeys: string[];
  projectId: string | null;
};

export function createLoroGateway(services: LoroGatewayServices) {
  let accepting = true;
  const connections = new Set<LoroGatewayConnection>();
  const access = createRoomAccessIndex();
  const { presence } = services;
  const unsubscribeAccess = services.fileAccessChanges.subscribe((change) => {
    for (const room of access.matching(fileAccessChangeKey(change))) void room.recheck();
  });
  const unsubscribeEnds = services.documents.onRoomsEnded((documentIds) => {
    const ended = new Set<string>(documentIds);
    for (const connection of connections)
      for (const [name, joined] of [...connection.joined])
        if (joined.documentId !== null && ended.has(joined.documentId))
          endRoom(connection, name, LORO_ROOM_ERROR.DOCUMENT_DELETED);
  });

  function send(connection: LoroGatewayConnection, message: ProtocolMessage) {
    if (!connection.closed) connection.peer.send(encode(message));
  }

  function sendBatch(
    connection: LoroGatewayConnection,
    roomId: string,
    batch: Uint8Array,
    crdt?: typeof LORO_CONTROL_CRDT,
  ) {
    if (connection.closed) return;
    for (const frame of docUpdateFrames(roomId, batch, freshBatchId(), crdt))
      connection.peer.send(frame);
  }

  function drop(connection: LoroGatewayConnection, name: string) {
    const joined = connection.joined.get(name);
    if (!joined) return;
    connection.joined.delete(name);
    presence.leave(connection, name);
    joined.unsubscribe();
    access.unregister(joined.registration);
  }

  function endRoom(
    connection: LoroGatewayConnection,
    name: string,
    error: { code: (typeof LORO_ROOM_ERROR)[keyof typeof LORO_ROOM_ERROR]["code"]; reason: string },
  ) {
    drop(connection, name);
    send(connection, {
      type: MessageType.RoomError,
      crdt: CrdtType.Loro,
      roomId: name,
      code: error.code,
      message: error.reason,
    });
  }

  async function findAccess(userId: UserId, target: FileTarget) {
    const edit = await services.fileAccess.authorize({ accountId: userId }, target, "edit");
    if (isFileAccessDenied(edit) && (edit.level !== "read" || !edit.facts))
      return { kind: edit.facts ? ("denied" as const) : ("missing" as const) };
    const facts = edit.facts as FileFacts;
    const readOnlyWhy = closedOwnerWhy(facts);
    return {
      kind: "admitted" as const,
      permission: readOnlyWhy || isFileAccessDenied(edit) ? ("read" as const) : ("write" as const),
      readOnlyWhy,
      facts,
    };
  }

  async function admit(
    userId: UserId,
    room: DocumentRoom,
    clientSchema: CollabSchemaVersion,
  ): Promise<Admission> {
    const { documentId } = room;
    const target: FileTarget =
      room.kind === "fork"
        ? { kind: "draft", documentId, draftId: room.draftId }
        : { kind: "restore", documentId };
    const found = await findAccess(userId, target);
    if (found.kind !== "admitted") {
      const removed = await services.documents.roomRemoval(documentId);
      if (!removed) {
        // Live is unknown until its create lands in the Live tree, even if a fork has text.
        // Missing placement is retryable; existing placement without access is not.
        if (room.kind === "live")
          throw new JoinRefused(
            found.kind === "missing"
              ? LORO_JOIN_ERROR.DOCUMENT_UNKNOWN
              : LORO_JOIN_ERROR.PERMISSION_DENIED,
          );
        const live = await findAccess(userId, { kind: "restore", documentId });
        const known = (await services.documents.schemaVersion(documentId)) !== null;
        throw new JoinRefused(
          known && live.kind !== "admitted"
            ? LORO_JOIN_ERROR.PERMISSION_DENIED
            : LORO_JOIN_ERROR.DOCUMENT_UNKNOWN,
        );
      }
      const history = await services.fileAccess.historyAccess({ accountId: userId }, documentId);
      throw new JoinRefused(
        history === "deleted"
          ? LORO_JOIN_ERROR.DOCUMENT_DELETED
          : LORO_JOIN_ERROR.PERMISSION_DENIED,
      );
    }
    const stored = await services.documents.upgradeSchema(documentId);
    if (stored && !serverServesHead(stored, COLLAB_SCHEMA_VERSION))
      throw new JoinRefused(LORO_JOIN_ERROR.DOCUMENT_SCHEMA_STALE);
    if (stored && !headAdmitsClient(clientSchema, stored))
      throw new JoinRefused(LORO_JOIN_ERROR.CLIENT_SCHEMA_SUPERSEDED);
    return {
      permission: found.permission,
      readOnlyWhy: found.readOnlyWhy,
      target,
      accessKeys: accessKeys(found.facts, documentId, userId),
      projectId: found.facts.owner.kind === "project" ? found.facts.owner.projectId : null,
    };
  }

  async function join(connection: LoroGatewayConnection, message: JoinRequest) {
    const name = message.roomId;
    const refuse = (refusal: JoinRefusal) =>
      send(connection, {
        type: MessageType.JoinError,
        crdt: CrdtType.Loro,
        roomId: name,
        code: refusal.code,
        message: refusal.appCode,
        appCode: refusal.appCode,
      });
    const auth = decodeLoroJoinAuth(message.auth);
    const parsedSchema = auth ? parseCollabSchemaVersion(auth.schema) : null;
    if (!auth || !parsedSchema) return refuse(LORO_JOIN_ERROR.BAD_AUTH);
    const { userId } = connection.peer;
    if (auth.account !== userId) return refuse(LORO_JOIN_ERROR.ACCOUNT_CHANGED);
    const room = parseLoroRoomName(name);
    if (!room || loroRoomName(room) !== name) return refuse(LORO_JOIN_ERROR.PERMISSION_DENIED);
    drop(connection, name);
    if (room.kind === "tree") return joinTree(connection, message, room.list, refuse);
    let admission: Admission;
    try {
      admission = await admit(userId, room, parsedSchema);
    } catch (cause) {
      if (cause instanceof JoinRefused) return refuse(cause.refusal);
      throw cause;
    }
    let keys = admission.accessKeys.join();
    return openRoom(connection, message, refuse, {
      documentId: room.documentId,
      permission: admission.permission,
      accessKeys: admission.accessKeys,
      write: async (batch) => {
        await services.rooms.write(room, batch, connection.id);
      },
      subscribe: (hear) =>
        services.rooms.subscribe(room, (batch) => {
          if (batch.origin !== connection.id) hear(batch.batch);
        }),
      async stillAdmitted() {
        const settled = await findAccess(userId, admission.target);
        if (
          settled.kind !== "admitted" ||
          settled.permission !== admission.permission ||
          settled.readOnlyWhy !== admission.readOnlyWhy
        )
          return false;
        const next = accessKeys(settled.facts, room.documentId, userId);
        const nextJoined = next.join();
        if (nextJoined !== keys) {
          keys = nextJoined;
          return next;
        }
        return true;
      },
      moved: LORO_JOIN_ERROR.DOCUMENT_UNKNOWN,
      ...(auth.saved
        ? {
            subscribeSaved: (hear: (saved: Uint8Array) => void) =>
              services.rooms.subscribeSaved(room, hear),
          }
        : {}),
      sync: (version) => services.rooms.sync(room, version),
      extra: { readOnlyWhy: admission.readOnlyWhy },
      event: {
        room: room.kind,
        correlation: {
          documentId: room.documentId,
          ...(admission.projectId ? { projectId: admission.projectId } : {}),
        },
      },
    });
  }

  async function joinTree(
    connection: LoroGatewayConnection,
    message: JoinRequest,
    list: TreeListRef,
    refuse: (refusal: JoinRefusal) => void,
  ) {
    const { userId } = connection.peer;
    const opening = await services.trees.open(list, userId);
    // An optimistic owner can be joined before its create lands.
    if (opening === "unknown") return refuse(LORO_JOIN_ERROR.DOCUMENT_UNKNOWN);
    if (opening === "denied") return refuse(LORO_JOIN_ERROR.PERMISSION_DENIED);
    const { listId, permission, readOnlyWhy, projectId } = opening;
    const ownerKeys =
      list.kind === "work-scratch" || list.kind === "lineage-scratch" ? [ownerAccessKey(list)] : [];
    return openRoom(connection, message, refuse, {
      documentId: null,
      permission,
      accessKeys: [
        ...new Set([
          message.roomId,
          ...ownerKeys,
          ...(projectId ? [projectAccessKey(projectId), memberAccessKey(projectId, userId)] : []),
        ]),
      ],
      write: (batch) => services.trees.write(list, userId, batch),
      subscribe: (hear) => services.trees.subscribe(listId, hear),
      // A deletion between the open and the registration reached no room: ask once more.
      stillAdmitted: async () => {
        const settled = await services.trees.open(list, userId);
        return (
          typeof settled === "object" &&
          settled.listId === listId &&
          settled.permission === permission &&
          settled.readOnlyWhy === readOnlyWhy &&
          settled.projectId === projectId
        );
      },
      moved: LORO_JOIN_ERROR.DOCUMENT_UNKNOWN,
      sync: (version) => services.trees.sync(listId, version),
      extra: { list: listId, readOnlyWhy },
      event: { room: "tree" },
    });
  }

  async function openRoom(
    connection: LoroGatewayConnection,
    message: JoinRequest,
    refuse: (refusal: JoinRefusal) => void,
    source: {
      documentId: DocumentId | null;
      permission: Permission;
      accessKeys: string[];
      write(batch: Uint8Array): Promise<void>;
      subscribe(hear: (batch: Uint8Array) => void): () => void;
      stillAdmitted(): Promise<boolean | string[]>;
      moved: JoinRefusal;
      subscribeSaved?(hear: (saved: Uint8Array) => void): () => void;
      sync(version: Uint8Array): Promise<{
        version: Uint8Array;
        update: Uint8Array | null;
        saved?: Uint8Array;
      }>;
      extra: LoroJoinExtra;
      event: { room: string; correlation?: { documentId: DocumentId; projectId?: string } };
    },
  ) {
    const name = message.roomId;
    if (connection.closed) return;
    // Subscribe before the sync, so no batch falls between the copy's catch-up and the stream.
    const sendSaved = (saved: Uint8Array) =>
      sendBatch(connection, name, encodeLoroControl("saved", saved), LORO_CONTROL_CRDT);
    const heldSaved: Uint8Array[] = [];
    const unsubscribers: Array<() => void> = [];
    const joined: Joined = {
      documentId: source.documentId,
      permission: source.permission,
      write: source.write,
      held: [],
      unsubscribe: () => {
        for (const unsubscribe of unsubscribers) unsubscribe();
      },
      registration: {
        async recheck() {
          let admitted: boolean | string[];
          try {
            admitted = await source.stillAdmitted();
          } catch (cause) {
            emitEvent(services.eventSink, {
              level: "error",
              source: "collab.rooms",
              name: "room.access_recheck_failed",
              payload: { room: name, ...unknownToEventPayload(cause) },
            });
            if (connection.joined.get(name) === joined)
              endRoom(connection, name, LORO_ROOM_ERROR.SERVER_ERROR);
            return;
          }
          if (connection.joined.get(name) !== joined) return;
          if (!admitted) endRoom(connection, name, LORO_ROOM_ERROR.ACCESS_CHANGED);
          else if (Array.isArray(admitted)) access.register(joined.registration, admitted);
        },
      },
    };
    unsubscribers.push(
      source.subscribe((batch) => {
        if (joined.held) joined.held.push({ batch });
        else sendBatch(connection, name, batch);
      }),
    );
    if (source.subscribeSaved)
      unsubscribers.push(
        source.subscribeSaved((saved) => {
          if (joined.held) heldSaved.push(saved);
          else sendSaved(saved);
        }),
      );
    connection.joined.set(name, joined);
    access.register(joined.registration, source.accessKeys);
    // A change between admission and registration reached no room. Registered now, the room
    // hears every later change: ask once more, and end the room when the answer moved.
    const admitted = await source.stillAdmitted();
    if (connection.closed || connection.joined.get(name) !== joined) return;
    if (!admitted) {
      drop(connection, name);
      return refuse(source.moved);
    }
    if (Array.isArray(admitted)) access.register(joined.registration, admitted);
    const finishJoin = async (clientVersion: Uint8Array) => {
      joined.completeJoin = undefined;
      const sync = await source.sync(clientVersion);
      if (connection.closed || connection.joined.get(name) !== joined) return;
      send(connection, {
        type: MessageType.JoinResponseOk,
        crdt: CrdtType.Loro,
        roomId: name,
        permission: source.permission,
        version: new Uint8Array(),
        extra: encodeLoroJoinExtra(source.extra),
      });
      sendBatch(connection, name, encodeLoroControl("version", sync.version), LORO_CONTROL_CRDT);
      if (source.subscribeSaved && sync.saved) sendSaved(sync.saved);
      if (sync.update) sendBatch(connection, name, sync.update);
      const held = joined.held ?? [];
      joined.held = null;
      for (const { batch } of held) sendBatch(connection, name, batch);
      for (const saved of heldSaved) sendSaved(saved);
      emitEvent(services.eventSink, {
        level: "info",
        source: "collab.rooms",
        name: "room.join",
        ...(source.event.correlation ? { correlation: source.event.correlation } : {}),
        payload: {
          room: source.event.room,
          permission: source.permission,
          sentBytes: sync.update?.byteLength ?? 0,
        },
      });
    };
    joined.completeJoin = finishJoin;
  }

  async function update(
    connection: LoroGatewayConnection,
    name: string,
    batchId: HexString,
    updates: readonly Uint8Array[],
  ) {
    const ack = (status: (typeof UpdateStatusCode)[keyof typeof UpdateStatusCode]) =>
      send(connection, {
        type: MessageType.Ack,
        crdt: CrdtType.Loro,
        roomId: name,
        refId: batchId,
        status,
      });
    const joined = connection.joined.get(name);
    if (!joined || joined.completeJoin || joined.permission !== "write")
      return ack(UpdateStatusCode.PermissionDenied);
    try {
      for (const batch of updates) {
        if (connection.closed) return;
        await joined.write(batch);
      }
    } catch (cause) {
      if (cause instanceof EnvelopeError || cause instanceof CorruptDocBytesError)
        return endRoom(connection, name, LORO_ROOM_ERROR.CORRUPT_UPDATE);
      if (cause instanceof HistoryCutoffError) {
        emitEvent(services.eventSink, {
          level: "info",
          source: "collab.rooms",
          name: "room.refused_cutoff",
          ...(joined.documentId ? { correlation: { documentId: joined.documentId } } : {}),
          payload: { room: name, doc: cause.key },
        });
        return endRoom(connection, name, LORO_ROOM_ERROR.HISTORY_CUTOFF);
      }
      emitEvent(services.eventSink, {
        level: "error",
        source: "collab.rooms",
        name: "room.write_failed",
        ...(joined.documentId ? { correlation: { documentId: joined.documentId } } : {}),
        payload: { room: name, ...unknownToEventPayload(cause), ...errorMessageOf(cause) },
      });
      return endRoom(connection, name, LORO_ROOM_ERROR.SERVER_ERROR);
    }
    ack(UpdateStatusCode.Ok);
  }

  function relayPresence(connection: LoroGatewayConnection, message: ProtocolMessage) {
    if (!("roomId" in message)) return;
    const name = message.roomId;
    if (message.type === MessageType.Leave) return presence.leave(connection, name);
    if (!connection.joined.has(name)) return;
    if (message.type === MessageType.JoinRequest)
      return presence.join(connection, name, (frame) => send(connection, frame));
    if (message.type === MessageType.DocUpdate)
      return presence.update(connection, name, message.updates);
  }

  async function handleControl(
    connection: LoroGatewayConnection,
    roomId: string,
    updates: readonly Uint8Array[],
  ) {
    for (const bytes of updates) {
      const control = decodeLoroControl(bytes);
      if (control?.kind === "version") {
        const joined = connection.joined.get(roomId);
        if (joined?.completeJoin) await joined.completeJoin(control.payload);
      }
    }
  }

  async function handle(connection: LoroGatewayConnection, message: ProtocolMessage) {
    if (connection.closed) return;
    if (message.crdt === CrdtType.LoroEphemeralStore) return relayPresence(connection, message);
    if (message.crdt === LORO_CONTROL_CRDT && message.type === MessageType.DocUpdate)
      return handleControl(connection, message.roomId, message.updates);
    switch (message.type) {
      case MessageType.JoinRequest:
        return join(connection, message);
      case MessageType.DocUpdate:
        return update(connection, message.roomId, message.batchId, message.updates);
      case MessageType.Leave:
        return drop(connection, message.roomId);
      default:
        return;
    }
  }

  return {
    connect(peer: LoroGatewayPeer): LoroGatewayConnection | undefined {
      if (!accepting) {
        peer.close(WS_CLOSE.SERVER_SHUTDOWN.code, WS_CLOSE.SERVER_SHUTDOWN.reason);
        return;
      }
      const connection: LoroGatewayConnection = {
        id: `socket:${crypto.randomUUID()}`,
        peer,
        joined: new Map(),
        read: createFrameReader(),
        queue: Promise.resolve(),
        closed: false,
      };
      connections.add(connection);
      return connection;
    },

    message(connection: LoroGatewayConnection | undefined, data: Uint8Array): void {
      if (!connection || connection.closed) return;
      let message: ProtocolMessage | null;
      try {
        message = connection.read(data);
      } catch {
        return;
      }
      if (!message) return;
      const next = message;
      connection.queue = connection.queue
        .then(() =>
          runWithEventCorrelation({ traceId: connection.peer.traceId }, () =>
            handle(connection, next),
          ),
        )
        .catch((cause) => {
          emitEvent(services.eventSink, {
            level: "error",
            source: "collab.rooms",
            name: "socket.message_failed",
            payload: { ...unknownToEventPayload(cause), ...errorMessageOf(cause) },
          });
          if ("roomId" in next) endRoom(connection, next.roomId, LORO_ROOM_ERROR.SERVER_ERROR);
        });
    },

    close(connection: LoroGatewayConnection | undefined): void {
      if (!connection) return;
      connection.closed = true;
      for (const name of [...connection.joined.keys()]) drop(connection, name);
      connections.delete(connection);
    },

    async drain(): Promise<void> {
      accepting = false;
      unsubscribeAccess();
      unsubscribeEnds();
      const failures: unknown[] = [];
      for (const connection of connections) {
        try {
          this.close(connection);
          connection.peer.close(WS_CLOSE.SERVER_SHUTDOWN.code, WS_CLOSE.SERVER_SHUTDOWN.reason);
        } catch (error) {
          failures.push(error);
        }
      }
      await services.trees.dispose();
      if (failures.length) throw new AggregateError(failures, "Loro socket close failed");
    },
  };
}

export type LoroGateway = ReturnType<typeof createLoroGateway>;

function closedOwnerWhy(facts: FileFacts | null | undefined): ClosedOwnerWhy | undefined {
  for (const owner of [facts?.ownerWork, facts?.draftOwner]) {
    if (owner?.deleted) return "work_deleted";
    if (owner?.archived) return "work_archived";
    if (owner && "frozen" in owner && owner.frozen) return "chat_frozen";
  }
  if (facts?.ownerRootThreadId && facts.sourceHidden) return "chat_frozen";
  return undefined;
}

function accessKeys(facts: FileFacts, documentId: DocumentId, userId: UserId): string[] {
  const workIds: string[] = [];
  if (facts.ownerWork && !facts.ownerWork.isNoWork) workIds.push(facts.ownerWork.id);
  const { draftOwner } = facts;
  if (draftOwner?.workId) workIds.push(draftOwner.workId);
  const origin = draftOwner?.projectId;
  return [
    ...workIds.map((workId) => ownerAccessKey({ workId })),
    ...(facts.ownerRootThreadId ? [ownerAccessKey({ rootThreadId: facts.ownerRootThreadId })] : []),
    ...(draftOwner ? [draftAccessKey(draftOwner.draftId)] : []),
    ...(facts.owner.kind === "project"
      ? [projectAccessKey(facts.owner.projectId), memberAccessKey(facts.owner.projectId, userId)]
      : []),
    ...(origin && facts.owner.kind === "project" && origin !== facts.owner.projectId
      ? [
          projectAccessKey(origin),
          memberAccessKey(origin, userId),
          mountAccessKey(origin, facts.owner.projectId),
        ]
      : []),
    documentAccessKey(documentId),
  ];
}
