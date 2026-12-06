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
import { createLoroRoomTransport } from "../transport/loro-room-transport";

export const treeListRuntime = {
  LoroDoc,
  decodeEnvelope,
  docCovers,
  docVersion,
  encodeEnvelope,
  freshPeerId,
  STRUCTURE_KEY: STRUCTURE_KEY as DocKey,
  withVector,
  createLoroRoomTransport,
};

export type TreeListRuntime = typeof treeListRuntime;
