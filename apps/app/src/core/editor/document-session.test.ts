import "fake-indexeddb/auto";

import { randomUUID } from "node:crypto";
import {
  type AccountId,
  encodeLoroControl,
  LORO_CONTROL_CRDT,
  loroRoomName,
} from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import {
  batchEnd,
  encodeRoomVersion,
  type RoomVersion,
  STRUCTURE_KEY,
} from "@meridian/document-model";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import {
  CrdtType,
  type DocUpdate,
  decode,
  encode,
  MessageType,
  type ProtocolMessage,
  UpdateStatusCode,
} from "loro-protocol";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "@/core/cross-context-locks";
import { createLoroRoomTransport } from "@/core/transport/loro-room-transport";
import { DocumentSession, type DocumentSessionTransportFactory } from "./document-session";
import { DocumentSessionRegistry } from "./document-session-registry-implementation";
import { documentSessionPersistenceKey, LocalDocumentCopies } from "./local-document-copies";
import { roomContent } from "./room-content";

class RoomSocket {
  static readonly OPEN = 1;
  readonly readyState = RoomSocket.OPEN;
  onopen?: () => void;
  onmessage?: (event: { data: ArrayBuffer }) => void;
  readonly writes: DocUpdate[] = [];

  send(bytes: Uint8Array) {
    const message = decode(bytes);
    if (message.type === MessageType.DocUpdate && message.crdt === CrdtType.Loro)
      this.writes.push(message);
  }

  close() {}

  receive(message: ProtocolMessage) {
    this.onmessage?.({ data: Uint8Array.from(encode(message)).buffer });
  }
}

const schema = buildDocumentSchema();
function page(...words: string[]) {
  return schema.node(
    "doc",
    null,
    words.map((word) => schema.node("paragraph", { id: word }, schema.text(word))),
  );
}

function setup() {
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: new URL("https://app.meridian.test/") }),
  );
  const account = randomUUID() as AccountId;
  const room = { kind: "live", documentId: randomUUID() as DocumentId } as const;
  const persistence = {
    kind: "indexeddb",
    key: documentSessionPersistenceKey(account, room),
    granted: Promise.resolve(true),
  } as const;
  let nextSocket = deferred<RoomSocket>();
  vi.stubGlobal(
    "WebSocket",
    class extends RoomSocket {
      constructor() {
        super();
        nextSocket.resolve(this);
      }
    },
  );
  const transportFactory: DocumentSessionTransportFactory = ({ peer, copy }) =>
    createLoroRoomTransport({ room, peer, account, copy, onAccountChanged: () => {} });
  const sessions: DocumentSession[] = [];
  const start = (connect = false) => {
    const session = new DocumentSession({
      room,
      persistence,
      transportFactory: connect ? transportFactory : undefined,
    });
    sessions.push(session);
    return session;
  };
  const join = async () => {
    const socket = await nextSocket.promise;
    nextSocket = deferred<RoomSocket>();
    socket.onopen?.();
    socket.receive({
      type: MessageType.JoinResponseOk,
      roomId: loroRoomName(room),
      crdt: CrdtType.Loro,
      permission: "write",
      version: new Uint8Array(),
    });
    socket.receive({
      type: MessageType.DocUpdate,
      roomId: loroRoomName(room),
      crdt: LORO_CONTROL_CRDT,
      batchId: "0x0000000000000000",
      updates: [
        encodeLoroControl("version", encodeRoomVersion(new Map([[STRUCTURE_KEY, new Map()]]))),
      ],
    });
    return socket;
  };
  const ack = (socket: RoomSocket, update: DocUpdate, status: UpdateStatusCode) =>
    socket.receive({
      type: MessageType.Ack,
      roomId: loroRoomName(room),
      crdt: CrdtType.Loro,
      refId: update.batchId,
      status,
    });
  const saved = (socket: RoomSocket, version: RoomVersion) =>
    socket.receive({
      type: MessageType.DocUpdate,
      roomId: loroRoomName(room),
      crdt: LORO_CONTROL_CRDT,
      batchId: "0x0000000000000001",
      updates: [encodeLoroControl("saved", encodeRoomVersion(version))],
    });
  const close = async () => {
    await Promise.all(sessions.map((session) => session.destroy()));
    await new LocalDocumentCopies(account).clearAll();
  };
  return { account, room, transportFactory, start, join, ack, saved, close };
}

function nextContent(session: DocumentSession): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = session.subscribeContent(() => {
      unsubscribe();
      resolve();
    });
  });
}

function sentBatch(socket: RoomSocket): DocUpdate {
  const update = socket.writes.at(-1);
  if (!update) throw new Error("Room sent no document update");
  return update;
}

function endOf(update: DocUpdate): RoomVersion {
  const [batch] = update.updates;
  if (!batch) throw new Error("Document update carried no batch");
  return batchEnd(batch);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps another tab's words unsaved after this tab's save and after reopening the local copy", async () => {
  const rig = setup();
  try {
    const editor = rig.start(true);
    const other = rig.start();
    const socket = await rig.join();
    await Promise.all([editor.whenSynced(), other.whenLocalPersistenceSynced()]);
    expect(editor.hasUnsavedEdits()).toBe(false);

    const received = nextContent(editor);
    other.writeDocument(page("Other"));
    await received;

    editor.writeDocument(page("Other", "Mine"));
    const mine = sentBatch(socket);
    rig.ack(socket, mine, UpdateStatusCode.Ok);
    await editor.whenSentAcknowledged();
    rig.saved(socket, endOf(mine));
    expect(editor.hasUnsavedEdits()).toBe(true);

    await Promise.all([editor.destroy(), other.destroy()]);
    const reopened = rig.start();
    await reopened.whenLocalPersistenceSynced();
    expect(roomContent(reopened.docs).textContent).toBe("OtherMine");
    expect(reopened.hasUnsavedEdits()).toBe(true);
  } finally {
    await rig.close();
  }
});

it("relays a quiet tab's batch and waits for the stored copy to be saved before sign-out", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const rig = setup();
  const accountClosing = new AbortController();
  const registry = new DocumentSessionRegistry(
    rig.account,
    accountClosing.signal,
    () => rig.transportFactory,
    () => true,
  );
  try {
    const editor = rig.start(true);
    const other = rig.start();
    const socket = await rig.join();
    await Promise.all([editor.whenSynced(), other.whenLocalPersistenceSynced()]);

    const received = nextContent(editor);
    other.writeDocument(page("Offline words"));
    const written = other.docs.version();
    await received;
    await vi.advanceTimersByTimeAsync(3_999);
    expect(socket.writes).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    const update = sentBatch(socket);
    expect(endOf(update)).toEqual(written);

    let acknowledged = false;
    const receipt = editor.whenSentAcknowledged().then(() => (acknowledged = true));
    rig.ack(socket, update, UpdateStatusCode.PermissionDenied);
    await vi.advanceTimersByTimeAsync(0);
    expect(acknowledged).toBe(false);
    expect(editor.getSnapshot().serverHasLocalChanges).toBe(false);

    await Promise.all([editor.destroy(), other.destroy(), receipt]);
    expect(registry.openSession(rig.room)).toBeNull();

    let settled = false;
    const signOut = registry.settleUnsentEdits(10_000).then((result) => {
      settled = true;
      return result;
    });
    const reopened = await Promise.race([rig.join(), signOut.then(() => null)]);
    if (!reopened) throw new Error("Sign-out finished before opening the local copy");
    const resent = sentBatch(reopened);
    expect(endOf(resent)).toEqual(written);
    rig.ack(reopened, resent, UpdateStatusCode.Ok);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    rig.saved(reopened, written);
    await expect(signOut).resolves.toBe(true);
  } finally {
    accountClosing.abort();
    await registry.close();
    await rig.close();
  }
});
