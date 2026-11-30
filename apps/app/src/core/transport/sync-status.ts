import type { RoomConnectionState } from "./loro-room-transport";

export type RoomSyncStatus =
  | "waiting"
  | "synced"
  | "offline"
  | "broken"
  | "unauthenticated"
  | "denied";

export function syncStatusOf(state: RoomConnectionState, synced: boolean): RoomSyncStatus {
  switch (state.kind) {
    case "connected":
      return synced ? "synced" : "waiting";
    case "connecting":
    case "disconnected":
      return synced ? "offline" : "waiting";
    case "signed-out":
      return "unauthenticated";
    case "unauthorized":
      return "denied";
    default:
      return "broken";
  }
}
