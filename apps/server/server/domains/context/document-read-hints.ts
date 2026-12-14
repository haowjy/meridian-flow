import { classifyDocumentKind, classifyTreeEntry } from "@meridian/contracts/address";
import { agentsLocationOf } from "@meridian/contracts/agents";
import {
  type DocumentRoom,
  loroRoomName,
  parseLoroRoomName,
  sourceAddress,
} from "@meridian/contracts/protocol";
import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import type { DetachedWorkTracker } from "../../shared/detached-work.js";
import { createKeyedCoalescer } from "../../shared/keyed-coalescer.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../observability/index.js";
import { loadDocumentAddresses } from "../tree/index.js";
import type { ProjectWakeHub } from "./project-wake-hub.js";

const SETTLE_MS = 250;
const PLACE_TTL_MS = 60_000;
const PLACES = 5000;

type Place =
  | { kind: "agent"; projectId: ProjectId }
  | { kind: "account-agent"; userId: string }
  | { kind: "comment"; projectId: ProjectId }
  | { kind: "note"; projectId: ProjectId };

export function createDocumentReadHints(deps: {
  db: Database;
  backgroundTasks: DetachedWorkTracker;
  wake: Pick<ProjectWakeHub, "publish" | "publishToUser">;
  eventSink?: EventSink;
}) {
  const places = new Map<string, { place: Place | null; at: number }>();

  async function placeOf(room: DocumentRoom, key: string): Promise<Place | null> {
    const known = places.get(key);
    if (known && Date.now() - known.at < PLACE_TTL_MS) return known.place;
    const [address] = await loadDocumentAddresses(
      deps.db,
      { ids: [room.documentId] },
      room.kind === "fork" ? { kind: "draft", draftId: room.draftId } : undefined,
    );
    let place: Place | null = null;
    if (address?.owner.kind === "project" && classifyDocumentKind(address.path) === "comment") {
      place = { kind: "comment", projectId: address.owner.projectId as ProjectId };
    } else if (address?.owner.kind === "project" && classifyTreeEntry(address.path) === "note") {
      place = { kind: "note", projectId: address.owner.projectId as ProjectId };
    } else if (
      room.kind === "live" &&
      address &&
      !address.deleted &&
      agentsLocationOf(sourceAddress(address.scheme, address.path))
    ) {
      place =
        address.owner.kind === "account"
          ? { kind: "account-agent", userId: address.owner.userId }
          : { kind: "agent", projectId: address.owner.projectId as ProjectId };
    }
    places.delete(key);
    places.set(key, { place, at: Date.now() });
    if (places.size > PLACES) places.delete(places.keys().next().value as string);
    return place;
  }

  async function wake(key: string) {
    const room = parseLoroRoomName(key);
    if (!room || room.kind === "tree") return;
    const place = await placeOf(room, key);
    switch (place?.kind) {
      case "comment":
        await deps.wake.publish({
          type: "comments-hint",
          projectId: place.projectId,
          ...(room.kind === "fork" ? { draft: room.draftId } : {}),
        });
        break;
      case "note":
        await deps.wake.publish({
          type: "notes-hint",
          projectId: place.projectId,
          note: room.documentId,
          ...(room.kind === "fork" ? { draft: room.draftId } : {}),
        });
        break;
      case "agent":
        await deps.wake.publish({ type: "agent-files-hint", projectId: place.projectId });
        break;
      case "account-agent":
        deps.wake.publishToUser(place.userId, (projectId) => ({
          type: "agent-files-hint",
          projectId: projectId as ProjectId,
        }));
        break;
    }
  }

  const hints = createKeyedCoalescer<string>({
    debounceMs: SETTLE_MS,
    run: (key) => deps.backgroundTasks.track(wake(key), "document-read-hint"),
    onError: (room, cause) => {
      if (deps.eventSink)
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "context.document-read-hint",
          name: "DocumentReadHintFailed",
          payload: { room, ...unknownToEventPayload(cause) },
        });
    },
  });

  return {
    hint(room: DocumentRoom) {
      hints.schedule(loroRoomName(room));
    },
    stop() {
      void hints.stop();
    },
  };
}
