import { CLOSED_OWNER_WHYS, type ClosedOwnerWhy } from "@meridian/contracts/commands";
import {
  decodeLoroJoinExtra,
  encodeLoroJoinAuth,
  LORO_JOIN_ERROR,
  LORO_ROOM_ERROR,
  LORO_SAVE_FAILED_CRDT,
  LORO_SAVED_CRDT,
  LORO_VERSION_CRDT,
  LORO_WS_PATH,
  type LoroRoom,
  loroRoomErrorOf,
  loroRoomName,
  SOCKET_PING_TIMEOUT_MS,
  WS_CLOSE,
} from "@meridian/contracts/protocol";
import {
  batchEnd,
  type DocKey,
  type DocVersion,
  decodeRoomVersion,
  encodeRoomVersion,
  mergeVersion,
  type RoomVersion,
  versionCovers,
} from "@meridian/document-model";
import { COLLAB_SCHEMA_VERSION, formatCollabSchemaVersion } from "@meridian/prosemirror-schema";
import {
  bytesToHex,
  CrdtType,
  decode,
  encode,
  MAX_MESSAGE_SIZE,
  MessageType,
  type ProtocolMessage,
  RoomErrorCode,
  UpdateStatusCode,
} from "loro-protocol";
import type { ConnectivityHintsPort } from "./connectivity-hints";
import { buildSameOriginWsUrl } from "./dev-transport";
import { notifyLoroMessage, notifyLoroSocketClose, notifyLoroSocketOpen } from "./wire-tap";

export type RoomResetReason =
  | typeof LORO_JOIN_ERROR.CLIENT_SCHEMA_SUPERSEDED.appCode
  | typeof LORO_JOIN_ERROR.DOCUMENT_SCHEMA_STALE.appCode
  | typeof LORO_JOIN_ERROR.DOCUMENT_DELETED.appCode;

export type ResetDisposition = "schema" | "removed";

export type RoomConnectionState =
  | { kind: "connecting"; attempt: number }
  | { kind: "connected" }
  | { kind: "disconnected" }
  | { kind: "signed-out" }
  | { kind: "reset"; reason: RoomResetReason; disposition: ResetDisposition }
  | { kind: "unauthorized"; reason: string; code?: number }
  | { kind: "terminal"; reason: string };

export type RoomAccess = "edit" | "read";

export type PresenceTransport = {
  apply(update: Uint8Array): void;
  encodeSelf(): Uint8Array;
  subscribeLocalUpdates(listener: (update: Uint8Array) => void): () => void;
  resetRemote(): void;
};

export type TransportedCopy = {
  version(): RoomVersion;
  exportSince(since: RoomVersion): Uint8Array | null;
  importRemote(batch: Uint8Array, source: ServerBatch): void;
};

export type ServerBatch = "catch-up" | "landing";

export type LoroRoomTransportOptions = {
  room: LoroRoom;
  peer: string;
  account: string;
  onAccountChanged: () => void;
  copy: TransportedCopy;
  presence?: PresenceTransport;
  onJoined?: (extra: Uint8Array | undefined) => "rejoin" | undefined;
  connectivityHints?: ConnectivityHintsPort;
};

export type LoroRoomTransport = {
  send(batch: Uint8Array): void;
  sendLacking(): void;
  /**
   * Resolves once every batch sent so far is acknowledged. A room that is not joined (offline or
   * signed out) is waited for until it joins and its Join's batch (what the server lacks, the
   * typing done while away included) is acknowledged. Ending or cancelling the wait is not delivery.
   */
  whenSentAcknowledged(signal?: AbortSignal, want?: RoomVersion): Promise<boolean>;
  serverVersion(): RoomVersion;
  savedVersion(): RoomVersion;
  readonly synced: boolean;
  readonly whenSynced: Promise<void>;
  subscribeStatus(listener: (state: RoomConnectionState) => void): () => void;
  subscribeAccess(listener: (access: RoomAccess, readOnlyWhy?: ClosedOwnerWhy) => void): () => void;
  subscribeServerAcknowledgement(listener: (acknowledged: boolean) => void): () => void;
  subscribeSaved(listener: () => void): () => void;
  subscribeSaveFailed(listener: (failed: boolean) => void): () => void;
  destroy(): void;
};

const RESET_REASONS: readonly string[] = [
  LORO_JOIN_ERROR.DOCUMENT_DELETED.appCode,
  LORO_JOIN_ERROR.CLIENT_SCHEMA_SUPERSEDED.appCode,
  LORO_JOIN_ERROR.DOCUMENT_SCHEMA_STALE.appCode,
];

const RETRY_MS = [250, 1_000, 2_500, 5_000, 10_000];
/** Room payload per fragment, under the protocol's 256 KiB message limit with header room. */
const FRAGMENT_BYTES = MAX_MESSAGE_SIZE - 4 * 1024;

function resetState(reason: RoomResetReason): RoomConnectionState {
  return {
    kind: "reset",
    reason,
    disposition: reason === LORO_JOIN_ERROR.DOCUMENT_DELETED.appCode ? "removed" : "schema",
  };
}

function randomBatchId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

const frame = (message: ProtocolMessage) => encode(message) as Uint8Array<ArrayBuffer>;

export function createLoroRoomTransport({
  room,
  peer,
  account,
  onAccountChanged,
  copy,
  presence,
  onJoined,
  connectivityHints,
}: LoroRoomTransportOptions): LoroRoomTransport {
  const roomId = loroRoomName(room);
  const statusListeners = new Set<(state: RoomConnectionState) => void>();
  const accessListeners = new Set<(access: RoomAccess, readOnlyWhy?: ClosedOwnerWhy) => void>();
  const ackListeners = new Set<(acknowledged: boolean) => void>();
  const savedListeners = new Set<() => void>();
  const saveFailedListeners = new Set<(failed: boolean) => void>();
  let state: RoomConnectionState = { kind: "connecting", attempt: 1 };
  let access: RoomAccess | null = null;
  let readOnlyWhy: ClosedOwnerWhy | undefined;
  let socket: WebSocket | null = null;
  let joined = false;
  let pendingJoin: { permission: "read" | "write"; readOnlyWhy?: ClosedOwnerWhy } | null = null;
  let saveFailed = false;
  let destroyed = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  const unacked = new Map<string, RoomVersion>();
  const sentWaiters = new Set<{
    ids: Set<string> | null;
    want?: RoomVersion;
    finish: (delivered: boolean) => void;
  }>();
  const settleSentWaiters = () => {
    for (const waiter of sentWaiters) {
      if (destroyed || ended()) {
        waiter.finish(false);
      } else if (!connected()) {
        waiter.ids = null;
      } else if (waiter.want) {
        if (versionCovers(server, waiter.want)) waiter.finish(true);
        else if (access === "read" || !versionCovers(copy.version(), waiter.want))
          waiter.finish(false);
      } else {
        waiter.ids ??= new Set(unacked.keys());
        if (![...waiter.ids].some((id) => unacked.has(id))) waiter.finish(true);
      }
    }
  };
  const server = new Map<DocKey, DocVersion>();
  const saved = new Map<DocKey, DocVersion>();
  const emitSaved = () => {
    for (const listener of savedListeners) listener();
  };
  const emitSaveFailed = (failed: boolean) => {
    if (saveFailed === failed) return;
    saveFailed = failed;
    for (const listener of saveFailedListeners) listener(failed);
  };
  const fragments = new Map<string, { count: number; parts: Uint8Array[] }>();
  let resolveSynced!: () => void;
  const whenSynced = new Promise<void>((resolve) => {
    resolveSynced = resolve;
  });
  let synced = false;
  // Count batches handed to the copy: IME can delay the actual import past this callback.
  let catchUp: { want: RoomVersion; handed: Map<DocKey, DocVersion> } | null = null;
  const settleCatchUp = () => {
    if (!catchUp || !versionCovers(catchUp.handed, catchUp.want)) return;
    catchUp = null;
    if (synced) return;
    synced = true;
    resolveSynced();
  };

  const emitStatus = (next: RoomConnectionState) => {
    state = next;
    for (const listener of statusListeners) listener(state);
    emitAck();
  };
  const connected = () => state.kind === "connected" && joined;
  const acknowledged = () => connected() && unacked.size === 0;
  let lastAck: boolean | null = null;
  const emitAck = () => {
    settleSentWaiters();
    const value = acknowledged();
    if (value === lastAck) return;
    lastAck = value;
    for (const listener of ackListeners) listener(value);
  };
  const emitAccess = (next: RoomAccess, why?: ClosedOwnerWhy) => {
    access = next;
    readOnlyWhy = why;
    for (const listener of accessListeners) listener(next, why);
  };
  const ended = () =>
    state.kind === "reset" || state.kind === "terminal" || state.kind === "unauthorized";

  const transmit = (ws: WebSocket, message: ProtocolMessage) => {
    const bytes = frame(message);
    notifyLoroMessage("client_to_server", roomId, message, bytes.byteLength);
    ws.send(bytes);
  };
  const write = (message: ProtocolMessage) => {
    if (socket?.readyState === WebSocket.OPEN) transmit(socket, message);
  };
  const sendBatch = (crdt: CrdtType, bytes: Uint8Array) => {
    const batchId = randomBatchId();
    if (bytes.length <= FRAGMENT_BYTES) {
      write({ type: MessageType.DocUpdate, crdt, roomId, updates: [bytes], batchId });
      return batchId;
    }
    const count = Math.ceil(bytes.length / FRAGMENT_BYTES);
    write({
      type: MessageType.DocUpdateFragmentHeader,
      crdt,
      roomId,
      batchId,
      fragmentCount: count,
      totalSizeBytes: bytes.length,
    });
    for (let index = 0; index < count; index++)
      write({
        type: MessageType.DocUpdateFragment,
        crdt,
        roomId,
        batchId,
        index,
        fragment: bytes.subarray(index * FRAGMENT_BYTES, (index + 1) * FRAGMENT_BYTES),
      });
    return batchId;
  };
  const sendDoc = (bytes: Uint8Array) => {
    if (!joined || access === "read") return;
    unacked.set(sendBatch(CrdtType.Loro, bytes), batchEnd(bytes));
    emitAck();
  };
  const sendLacking = () => {
    if (!joined) return;
    const carried = new Map(server);
    for (const version of unacked.values()) mergeVersion(carried, version);
    const lacking = copy.exportSince(carried);
    if (lacking) sendDoc(lacking);
  };

  const receiveSaved = (bytes: Uint8Array) => {
    const version = decodeRoomVersion(bytes);
    mergeVersion(saved, version);
    mergeVersion(server, version);
    emitSaveFailed(false);
    settleSentWaiters();
    emitSaved();
  };

  const receiveJoinVersion = (bytes: Uint8Array) => {
    if (!pendingJoin) return;
    const { permission, readOnlyWhy: why } = pendingJoin;
    pendingJoin = null;
    joined = true;
    attempt = 0;
    server.clear();
    const joinVersion = decodeRoomVersion(bytes);
    mergeVersion(server, joinVersion);
    // Nothing counts as saved on this connection until the server's saved frame says so.
    saved.clear();
    emitSaveFailed(false);
    if (permission === "write") emitAccess("edit");
    else emitAccess("read", why);
    if (presence) {
      presence.resetRemote();
      write({
        type: MessageType.JoinRequest,
        crdt: CrdtType.LoroEphemeralStore,
        roomId,
        auth: new Uint8Array(),
        version: new Uint8Array(),
      });
      const local = presence.encodeSelf();
      if (local.length > 0) sendBatch(CrdtType.LoroEphemeralStore, local);
    }
    sendLacking();
    catchUp = { want: joinVersion, handed: new Map(copy.version()) };
    settleCatchUp();
    emitStatus({ kind: "connected" });
    emitSaved();
  };

  const receive = (crdt: CrdtType, bytes: Uint8Array) => {
    if (crdt === LORO_VERSION_CRDT) receiveJoinVersion(bytes);
    else if (crdt === LORO_SAVED_CRDT) receiveSaved(bytes);
    else if (crdt === LORO_SAVE_FAILED_CRDT) emitSaveFailed(true);
    else receiveBatch(bytes);
  };

  const receiveBatch = (bytes: Uint8Array) => {
    const received = batchEnd(bytes);
    // Before the import: the session reads the server's version to learn another tab's ops landed.
    mergeVersion(server, received);
    settleSentWaiters();
    copy.importRemote(bytes, catchUp === null ? "landing" : "catch-up");
    if (catchUp) mergeVersion(catchUp.handed, received);
    settleCatchUp();
  };

  const onMessage = (message: ProtocolMessage) => {
    if (message.roomId !== roomId) return;
    if (message.crdt === CrdtType.LoroEphemeralStore) {
      if (presence && message.type === MessageType.DocUpdate)
        for (const update of message.updates) presence.apply(update);
      return;
    }
    switch (message.type) {
      case MessageType.JoinResponseOk: {
        if (onJoined?.(message.extra) === "rejoin") {
          socket?.close(1000, "rejoin");
          return;
        }
        pendingJoin = {
          permission: message.permission,
          readOnlyWhy:
            message.permission === "write"
              ? undefined
              : decodeLoroJoinExtra(message.extra).readOnlyWhy,
        };
        return;
      }
      case MessageType.JoinError: {
        // The protocol carries appCode only on AppError; an AuthFailed refusal names it in message.
        const code = message.appCode ?? message.message;
        if (RESET_REASONS.includes(code)) return end(resetState(code as RoomResetReason));
        if (code === LORO_JOIN_ERROR.PERMISSION_DENIED.appCode)
          return end({ kind: "unauthorized", reason: code, code: message.code });
        if (code === LORO_JOIN_ERROR.ACCOUNT_CHANGED.appCode) {
          end({ kind: "terminal", reason: code });
          return onAccountChanged();
        }
        if (code === LORO_JOIN_ERROR.BAD_AUTH.appCode)
          return end({ kind: "terminal", reason: code });
        socket?.close(1000, "join-refused");
        return;
      }
      case MessageType.DocUpdate:
        for (const update of message.updates) receive(message.crdt, update);
        return;
      case MessageType.DocUpdateFragmentHeader:
        fragments.set(message.batchId, { count: message.fragmentCount, parts: [] });
        return;
      case MessageType.DocUpdateFragment: {
        const pending = fragments.get(message.batchId);
        if (!pending) return;
        pending.parts[message.index] = message.fragment;
        if (pending.parts.filter(Boolean).length < pending.count) return;
        fragments.delete(message.batchId);
        let size = 0;
        for (const part of pending.parts) size += part.length;
        const whole = new Uint8Array(size);
        let at = 0;
        for (const part of pending.parts) {
          whole.set(part, at);
          at += part.length;
        }
        receive(message.crdt, whole);
        return;
      }
      case MessageType.Ack: {
        const version = unacked.get(message.refId);
        // A refused batch stays outstanding: the next Join sends what the server lacks.
        if (!version || message.status !== UpdateStatusCode.Ok) return;
        unacked.delete(message.refId);
        mergeVersion(server, version);
        emitAck();
        return;
      }
      case MessageType.RoomError: {
        const known = loroRoomErrorOf(message.message);
        if (known === LORO_ROOM_ERROR.DOCUMENT_DELETED)
          return end(resetState(LORO_JOIN_ERROR.DOCUMENT_DELETED.appCode));
        if (message.code === RoomErrorCode.RejoinSuggested) {
          if (known === LORO_ROOM_ERROR.ACCESS_CHANGED)
            emitAccess(
              "read",
              CLOSED_OWNER_WHYS.find((why) => message.message === `${known.reason}:${why}`),
            );
          socket?.close(1000, known === LORO_ROOM_ERROR.SERVER_ERROR ? "server-error" : "rejoin");
          return;
        }
        return end({ kind: "terminal", reason: known?.reason ?? message.message });
      }
    }
  };

  const connect = () => {
    if (destroyed || ended()) return;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    attempt += 1;
    if (state.kind !== "signed-out") emitStatus({ kind: "connecting", attempt });
    const ws = new WebSocket(buildSameOriginWsUrl(LORO_WS_PATH));
    ws.binaryType = "arraybuffer";
    socket = ws;
    ws.onopen = () => {
      notifyLoroSocketOpen(roomId, attempt);
      if (socket !== ws) return;
      heard(ws);
      transmit(ws, {
        type: MessageType.JoinRequest,
        crdt: CrdtType.Loro,
        roomId,
        auth: encodeLoroJoinAuth({
          schema: formatCollabSchemaVersion(COLLAB_SCHEMA_VERSION),
          peer,
          account,
          saved: true,
          versionFrame: true,
        }),
        version: new Uint8Array(),
      });
      sendBatch(LORO_VERSION_CRDT, encodeRoomVersion(copy.version()));
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      heard(ws);
      if (!(event.data instanceof ArrayBuffer)) return;
      const message = decode(new Uint8Array(event.data));
      notifyLoroMessage("server_to_client", roomId, message, event.data.byteLength);
      onMessage(message);
    };
    ws.onclose = (event) => {
      notifyLoroSocketClose(roomId, attempt, event.code, event.wasClean);
      closed(ws, event.code, event.reason);
    };
  };

  const heard = (ws: WebSocket) => {
    clearTimeout(silence);
    silence = setTimeout(() => drop(ws, "ping_timeout"), SOCKET_PING_TIMEOUT_MS);
  };

  // A half-open socket may not report its close for minutes: treat it as closed at once.
  const drop = (ws: WebSocket, reason: string) => {
    ws.close(1000, reason);
    closed(ws, 1000, reason);
  };

  const closed = (ws: WebSocket, code: number, reason: string) => {
    if (socket !== ws) return;
    clearTimeout(silence);
    socket = null;
    joined = false;
    pendingJoin = null;
    emitSaveFailed(false);
    unacked.clear();
    fragments.clear();
    if (destroyed || ended()) return;
    emitStatus(
      code === WS_CLOSE.AUTH_FAILED.code || state.kind === "signed-out"
        ? { kind: "signed-out" }
        : { kind: "disconnected" },
    );
    connectivityHints?.reportDisconnected(source);
    const delay =
      reason === "rejoin" && attempt <= 1 ? 0 : RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
    retryTimer = setTimeout(connect, delay);
  };

  const end = (next: RoomConnectionState) => {
    emitStatus(next);
    clearTimeout(silence);
    const ws = socket;
    socket = null;
    joined = false;
    pendingJoin = null;
    emitSaveFailed(false);
    ws?.close(1000, "room-ended");
  };

  const source = {};
  const unsubscribeHints = connectivityHints?.subscribe(source, (hint) => {
    if (hint === "retry-now" && !socket && !destroyed) connect();
    if (hint === "suspect-offline" && socket) drop(socket, "browser_offline");
  });
  const unsubscribePresence = presence?.subscribeLocalUpdates((bytes) => {
    if (joined) sendBatch(CrdtType.LoroEphemeralStore, bytes);
  });

  connect();

  return {
    send: sendDoc,
    sendLacking,
    whenSentAcknowledged(signal, want) {
      if (signal?.aborted) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const abort = () => waiter.finish(false);
        const waiter = {
          ids: null,
          want,
          finish: (delivered: boolean) => {
            sentWaiters.delete(waiter);
            signal?.removeEventListener("abort", abort);
            resolve(delivered);
          },
        };
        sentWaiters.add(waiter);
        signal?.addEventListener("abort", abort, { once: true });
        settleSentWaiters();
      });
    },
    serverVersion: () => server,
    savedVersion: () => saved,
    get synced() {
      return synced;
    },
    whenSynced,
    subscribeStatus(listener) {
      statusListeners.add(listener);
      listener(state);
      return () => statusListeners.delete(listener);
    },
    subscribeAccess(listener) {
      accessListeners.add(listener);
      if (access) listener(access, readOnlyWhy);
      return () => accessListeners.delete(listener);
    },
    subscribeServerAcknowledgement(listener) {
      ackListeners.add(listener);
      listener(acknowledged());
      return () => ackListeners.delete(listener);
    },
    subscribeSaved(listener) {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
    subscribeSaveFailed(listener) {
      saveFailedListeners.add(listener);
      listener(saveFailed);
      return () => saveFailedListeners.delete(listener);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      settleSentWaiters();
      clearTimeout(retryTimer);
      clearTimeout(silence);
      unsubscribeHints?.();
      unsubscribePresence?.();
      const ws = socket;
      socket = null;
      if (ws?.readyState === WebSocket.OPEN)
        transmit(ws, { type: MessageType.Leave, crdt: CrdtType.Loro, roomId });
      ws?.close(1000, "destroyed");
    },
  };
}
