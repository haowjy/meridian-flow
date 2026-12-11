import { CrdtType, JoinErrorCode, RoomErrorCode } from "loro-protocol";
import { z } from "zod";
import { CLOSED_OWNER_WHYS, type ClosedOwnerWhy } from "../commands/index.js";
import type { DocumentId, DraftId, ThreadId, WorkId } from "../ids.js";

export const LORO_WS_PATH = "/ws/loro";

/** A room socket's ping, outside the Loro protocol: a text frame the client never decodes. */
export const LORO_PING = "ping";

export type TreeListRef =
  | { kind: "project"; projectId: string }
  | { kind: "account"; userId: string }
  | { kind: "work-scratch"; workId: WorkId }
  | { kind: "lineage-scratch"; rootThreadId: ThreadId };

export type LoroRoom =
  | { kind: "live"; documentId: DocumentId }
  | { kind: "fork"; draftId: DraftId; documentId: DocumentId }
  | { kind: "tree"; list: TreeListRef };

export type DocumentRoom = Extract<LoroRoom, { kind: "live" | "fork" }>;

export function loroRoomName(room: LoroRoom): string {
  switch (room.kind) {
    case "live":
      return `live:${room.documentId}`;
    case "fork":
      return `fork:${room.draftId}:${room.documentId}`;
    case "tree":
      switch (room.list.kind) {
        case "project":
          return `tree:project:${room.list.projectId}`;
        case "account":
          return `tree:account:${room.list.userId}`;
        case "work-scratch":
          return `tree:work-scratch:${room.list.workId}`;
        case "lineage-scratch":
          return `tree:lineage-scratch:${room.list.rootThreadId}`;
      }
  }
}

export function parseLoroRoomName(name: string): LoroRoom | null {
  const [kind, ...parts] = name.split(":");
  if (parts.some((part) => part.length === 0)) return null;
  if (kind === "live" && parts.length === 1) return { kind: "live", documentId: parts[0] };
  if (kind === "fork" && parts.length === 2)
    return { kind: "fork", draftId: parts[0], documentId: parts[1] };
  if (kind === "tree" && parts.length === 2) {
    if (parts[0] === "project")
      return { kind: "tree", list: { kind: "project", projectId: parts[1] } };
    if (parts[0] === "work-scratch")
      return { kind: "tree", list: { kind: "work-scratch", workId: parts[1] } };
    if (parts[0] === "lineage-scratch")
      return { kind: "tree", list: { kind: "lineage-scratch", rootThreadId: parts[1] } };
    if (parts[0] === "account")
      return { kind: "tree", list: { kind: "account", userId: parts[1] } };
  }
  return null;
}

export function liveRoomOf(room: DocumentRoom): DocumentRoom {
  return { kind: "live", documentId: room.documentId };
}

export const SERVER_PEER_LIMIT = 1n << 48n;
export const PEER_ID_LIMIT = 1n << 64n;

export const ROOM_SAVE_MAX_WAIT_MS = 10_000;

/**
 * loro-protocol has no room-control messages and caps Join at MAX_MESSAGE_SIZE without
 * fragmentation. Flow's control payloads (join versions and saved versions) travel through
 * `docUpdateFrames` under this unused CRDT tag with a 1-byte kind prefix.
 */
export const LORO_CONTROL_CRDT = CrdtType.Flock;

export type LoroControlMessage =
  | { kind: "version"; payload: Uint8Array }
  | { kind: "saved"; payload: Uint8Array };

const CONTROL_KIND = {
  version: 1,
  saved: 2,
} as const;

export function encodeLoroControl(
  kind: LoroControlMessage["kind"],
  payload: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(1 + payload.byteLength);
  out[0] = CONTROL_KIND[kind];
  out.set(payload, 1);
  return out;
}

export function decodeLoroControl(bytes: Uint8Array): LoroControlMessage | null {
  if (bytes.byteLength === 0) return null;
  const payload = bytes.subarray(1);
  if (bytes[0] === CONTROL_KIND.version) return { kind: "version", payload };
  if (bytes[0] === CONTROL_KIND.saved) return { kind: "saved", payload };
  return null;
}

export interface LoroJoinAuth {
  schema: string;
  peer: string;
  account: string;
  saved?: true;
  versionFrame?: true;
}

const joinAuthSchema = z.object({
  v: z.literal(1),
  schema: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/),
  peer: z
    .string()
    .regex(/^\d{1,20}$/)
    .refine((peer) => BigInt(peer) >= SERVER_PEER_LIMIT && BigInt(peer) < PEER_ID_LIMIT),
  account: z.string().min(1),
  saved: z.literal(true).optional(),
  versionFrame: z.literal(true).optional(),
});

export function encodeLoroJoinAuth(auth: LoroJoinAuth): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ v: 1, ...auth }));
}

export function decodeLoroJoinAuth(bytes: Uint8Array): LoroJoinAuth | null {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  const parsed = joinAuthSchema.safeParse(value);
  if (!parsed.success) return null;
  const { schema, peer, account, saved, versionFrame } = parsed.data;
  return {
    schema,
    peer,
    account,
    ...(saved ? { saved } : {}),
    ...(versionFrame ? { versionFrame } : {}),
  };
}

export const LORO_JOIN_ERROR = {
  BAD_AUTH: { code: JoinErrorCode.AuthFailed, appCode: "bad-auth", terminal: true },
  PERMISSION_DENIED: {
    code: JoinErrorCode.AuthFailed,
    appCode: "permission-denied",
    terminal: true,
  },
  ACCOUNT_CHANGED: { code: JoinErrorCode.AuthFailed, appCode: "account-changed", terminal: true },
  DOCUMENT_UNKNOWN: { code: JoinErrorCode.AppError, appCode: "document-unknown", terminal: false },
  DOCUMENT_DELETED: { code: JoinErrorCode.AppError, appCode: "document-deleted", terminal: true },
  CLIENT_SCHEMA_SUPERSEDED: {
    code: JoinErrorCode.AppError,
    appCode: "client-schema-superseded",
    terminal: true,
  },
  DOCUMENT_SCHEMA_STALE: {
    code: JoinErrorCode.AppError,
    appCode: "document-schema-stale",
    terminal: true,
  },
} as const;

export const LORO_ROOM_ERROR = {
  ACCESS_CHANGED: { code: RoomErrorCode.RejoinSuggested, reason: "access-changed" },
  DOCUMENT_DELETED: { code: RoomErrorCode.Evicted, reason: "document-deleted" },
  CORRUPT_UPDATE: { code: RoomErrorCode.Evicted, reason: "corrupt-update" },
  HISTORY_CUTOFF: { code: RoomErrorCode.Evicted, reason: "history-cutoff" },
  SERVER_ERROR: { code: RoomErrorCode.RejoinSuggested, reason: "server-error" },
} as const;

export function loroAccessChangedReason(why?: ClosedOwnerWhy): string {
  const { reason } = LORO_ROOM_ERROR.ACCESS_CHANGED;
  return why ? `${reason}:${why}` : reason;
}

export type LoroJoinExtra = { readOnlyWhy?: ClosedOwnerWhy; list?: string };

export function encodeLoroJoinExtra(extra: LoroJoinExtra): Uint8Array {
  const value = {
    ...(extra.readOnlyWhy ? { readOnlyWhy: extra.readOnlyWhy } : {}),
    ...(extra.list ? { list: extra.list } : {}),
  };
  return Object.keys(value).length > 0
    ? new TextEncoder().encode(JSON.stringify(value))
    : new Uint8Array();
}

const joinExtraSchema = z.object({
  readOnlyWhy: z.enum(CLOSED_OWNER_WHYS).optional(),
  list: z.string().optional(),
});

export function decodeLoroJoinExtra(bytes: Uint8Array | undefined): LoroJoinExtra {
  if (!bytes || bytes.byteLength === 0) return {};
  try {
    const parsed = joinExtraSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed.success) return {};
    return {
      ...(parsed.data.readOnlyWhy ? { readOnlyWhy: parsed.data.readOnlyWhy } : {}),
      ...(parsed.data.list ? { list: parsed.data.list } : {}),
    };
  } catch {
    return {};
  }
}

export function loroRoomErrorOf(message: string) {
  return Object.values(LORO_ROOM_ERROR).find(
    (entry) => message === entry.reason || message.startsWith(`${entry.reason}:`),
  );
}
