import { createLoroRoomTransport } from "@/core/transport/loro-room-transport";
import { DocumentSession, historyCutOff } from "./document-session";
import { storedOpsBeyondMark, storedWordsBeyond } from "./unsent-words";

export const documentSessionRuntime = {
  DocumentSession,
  historyCutOff,
  storedOpsBeyondMark,
  storedWordsBeyond,
  createLoroRoomTransport,
};

export type DocumentSessionRuntime = typeof documentSessionRuntime;
