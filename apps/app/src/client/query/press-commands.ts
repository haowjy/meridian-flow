import type { CommandDriver, CommandKind, CommandRecord } from "@meridian/command-driver";
import { type DraftId, parseDraftItemKey } from "@meridian/contracts";
import {
  type PressAction,
  type PressResult,
  type PressScope,
  pressDrafts,
} from "@meridian/contracts/drafts";
import { apiProjectPath } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { QueryClient } from "@tanstack/react-query";

import type { CommandDomain } from "@/client/commands/driver-context";
import { submitCommand } from "@/client/commands/submit";
import type {
  DocumentSessionRegistryPort,
  RoomAcknowledgement,
  RoomAcknowledgementScope,
} from "@/core/editor/document-session-registry";
import { projectQueryKeys } from "./project-query-keys";
import { refreshDraftReads } from "./useOwnerDrafts";
import { whenRead } from "./when-read";
import { refreshWorksSnapshotSince } from "./works-projection-acquisition";

export const PRESS_KIND = "press";
export const PRESS_UNDO_KIND = "unpress";

type LocalPress = { projectId: string; acknowledgements?: readonly RoomAcknowledgement[] };

export type PressBody = LocalPress & PressAction;

export function reviewPressAction(
  verdict: "apply" | "discard",
  scope: PressScope,
  listId: string | null,
): PressAction {
  return { verdict, scope, ...(listId ? { listId } : {}) };
}

export type PressUndoBody = LocalPress & { pressCommandId: string };

/**
 * A press or Undo holds the lane of each draft it presses, so it goes after every earlier press
 * on any of them: a Work's press after a Discard of one of its drafts' chapters, not beside it.
 */
const PRESS_LANE = "press:";

export function pressRooms(record: CommandRecord): {
  drafts: DraftId[];
  documents: DocumentId[] | null;
} {
  const scope = (record.body as Partial<PressBody>).scope;
  return {
    drafts: record.lanes.flatMap((lane) =>
      lane.startsWith(PRESS_LANE) ? [lane.slice(PRESS_LANE.length) as DraftId] : [],
    ),
    documents: pressDocuments(scope),
  };
}

function pressDocuments(scope?: PressBody["scope"]): DocumentId[] | null {
  const parsed =
    scope && (scope.kind === "change" || scope.kind === "document")
      ? parseDraftItemKey(scope.item)
      : null;
  return parsed ? [parsed.documentId] : null;
}

function pressIncludes(
  drafts: readonly string[],
  documents: readonly DocumentId[] | null,
): RoomAcknowledgementScope["includesRoom"] {
  return (room) =>
    (!documents || documents.includes(room.documentId)) &&
    (room.kind === "fork" ? drafts.includes(room.draftId) : documents !== null);
}

export function capturePressEdits(
  registry: Pick<DocumentSessionRegistryPort, "unacknowledgedRooms"> | null,
  projectId: string,
  drafts: readonly string[],
  scope?: PressBody["scope"],
): readonly RoomAcknowledgement[] | undefined {
  return registry?.unacknowledgedRooms(
    projectId as ProjectId,
    pressIncludes(drafts, pressDocuments(scope)),
  );
}

function pressAcknowledgementScope(record: CommandRecord): RoomAcknowledgementScope {
  const { drafts, documents } = pressRooms(record);
  return {
    includesRoom: pressIncludes(drafts, documents),
    required: (record.body as LocalPress).acknowledgements,
  };
}

export function pressDomain(
  client: QueryClient,
  registry: Pick<
    DocumentSessionRegistryPort,
    "admit" | "openSession" | "restartUnavailableRoom" | "whenSentAcknowledged"
  >,
): CommandDomain {
  const opened = Date.now();
  let bound: CommandDriver | null = null;
  const settled = (record: CommandRecord) => {
    const observed = () => void bound?.observe((each) => each.id === record.id);
    const { projectId } = record.body as PressBody | PressUndoBody;
    const since = record.settledAt ?? Date.now();
    const before = since <= opened;
    const result = record.outcome?.result as PressResult | undefined;
    const restarts =
      !before && result?.status === "pressed"
        ? result.items.flatMap(({ node, tree }) => {
            const documentId = node as DocumentId;
            if (!tree || !registry.openSession({ kind: "live", documentId })) return [];
            return [
              registry.restartUnavailableRoom(registry.admit(projectId as ProjectId, documentId)),
            ];
          })
        : [];

    const read = whenRead(
      client,
      { queryKey: projectQueryKeys.draftsOf(projectId) },
      {
        loaded: before,
      },
    );
    void Promise.all([
      before
        ? refreshWorksSnapshotSince(client, projectId, since)
        : refreshDraftReads(client, projectId, new Set([undefined]), since),
      read,
      ...restarts,
    ]).then(observed);
  };
  const kinds: Record<string, CommandKind> = {
    [PRESS_KIND]: {
      version: 5,
      migrate: () => {
        throw new Error("A press from an older build");
      },
      request: ({ body }) => {
        const { projectId, acknowledgements: _acknowledgements, ...request } = body as PressBody;
        return { method: "POST", path: `${apiProjectPath(projectId)}/press`, body: request };
      },
      ready: (record, signal) =>
        registry.whenSentAcknowledged(
          (record.body as PressBody).projectId as ProjectId,
          pressAcknowledgementScope(record),
          signal,
        ),
      onSettled: settled,
    },
    [PRESS_UNDO_KIND]: {
      version: 1,
      migrate: (body) => body as PressUndoBody,
      request: ({ body }) => {
        const { projectId, pressCommandId } = body as PressUndoBody;
        return {
          method: "POST",
          path: `${apiProjectPath(projectId)}/press/undo`,
          body: { pressCommandId },
        };
      },
      ready: (record, signal) =>
        registry.whenSentAcknowledged(
          (record.body as PressUndoBody).projectId as ProjectId,
          pressAcknowledgementScope(record),
          signal,
        ),
      onSettled: settled,
    },
  };
  return {
    kinds,
    bind: (driver) => {
      bound = driver;
      return () => {
        if (bound === driver) bound = null;
      };
    },
  };
}

export function submitPress(
  driver: CommandDriver,
  body: PressBody,
  drafts = pressDrafts(body.scope),
) {
  return submitCommand(driver, {
    kind: PRESS_KIND,
    lanes: drafts.map((draft) => `${PRESS_LANE}${draft}`),
    body,
  });
}

export function submitPressUndo(
  driver: CommandDriver,
  drafts: readonly string[],
  body: PressUndoBody,
) {
  return submitCommand(driver, {
    kind: PRESS_UNDO_KIND,
    lanes: drafts.map((draft) => `${PRESS_LANE}${draft}`),
    body,
  });
}
