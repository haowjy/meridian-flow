import {
  type DocKey,
  decodeEnvelope,
  docCovers,
  docVersion,
  encodeEnvelope,
  freshPeerId,
  STRUCTURE_KEY,
  withVector,
} from "@meridian/document-model";
import { LoroDoc } from "loro-crdt";
import { DocumentSession, historyCutOff } from "@/core/editor/document-session";
import { storedOpsBeyondMark, storedWordsBeyond } from "@/core/editor/unsent-words";
import { createLoroRoomTransport } from "@/core/transport/loro-room-transport";

export const collabRuntime = {
  LoroDoc,
  decodeEnvelope,
  docCovers,
  docVersion,
  encodeEnvelope,
  freshPeerId,
  STRUCTURE_KEY: STRUCTURE_KEY as DocKey,
  withVector,
  DocumentSession,
  historyCutOff,
  storedOpsBeyondMark,
  storedWordsBeyond,
  createLoroRoomTransport,
};

export type CollabRuntime = typeof collabRuntime;
