import type { ShownMount } from "@/client/project-shell/store";
import type { OpenDocument } from "@/client/stores";
import type { PanePlace } from "../pane-place";
import type { Item } from "../views";

export type MainForSide =
  | { kind: "document"; documentId: string }
  | { kind: "chat"; chatId: string }
  | { kind: "chat-home" }
  | { kind: "landing" }
  | { kind: "opening" };

export type Described =
  | { status: "pending" }
  | { status: "failed"; retry: () => void }
  | { status: "trashed"; documentId: string }
  | { status: "ready"; document: OpenDocument | null };

export type Describing = {
  documentId: string;
  workId?: string;
  rootThreadId?: string;
  mount?: ShownMount;
};

export type SideFailure = { retry: () => void };

export function mainMode(main: MainForSide): Item["kind"] | null {
  if (main.kind === "opening") return null;
  return main.kind === "chat" || main.kind === "chat-home" ? "chat" : "document";
}

export function placeIn(kind: Item["kind"], main: MainForSide): PanePlace {
  return kind === (mainMode(main) ?? "document") ? "main" : "side";
}
