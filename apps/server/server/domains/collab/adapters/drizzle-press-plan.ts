import { type DraftId, type ProjectId, parseDraftItemKey, type TurnId } from "@meridian/contracts";
import type {
  PressAction,
  PressResult,
  PressScope,
  SkippedPressList,
} from "@meridian/contracts/drafts";
import { parseLoroRoomName } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { drafts, treeLists, treeNodeIds } from "@meridian/database/schema";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { CommandEnvelope } from "../../../shared/commands/command-record.js";
import {
  assertOutsideTransaction,
  currentDrizzleDb,
  type DrizzleDb,
} from "../../../shared/drizzle-transaction.js";
import { writeKeysForLists } from "../../tree/index.js";
import { scopeAccess } from "./drizzle-draft-list-scopes.js";
import { type DraftTreeList, listsHoldingDrafts } from "./drizzle-draft-tree-lists.js";
import { listsTouchedByTurn } from "./drizzle-turn-restore.js";

type ReviewAction = Extract<PressAction, { scope: PressScope }>;
type PlanInput =
  | { kind: "review"; action: ReviewAction }
  | { kind: "restore"; turn: TurnId; drafts: readonly DraftId[] }
  | { kind: "undo"; pressed: PressResult };

type List = { id: string; projectId: ProjectId | null };
type PressTarget = {
  id: string;
  list: DraftTreeList;
  drafts: readonly DraftId[];
};

export type PressPlan = {
  targets: PressTarget[];
  drafts: DraftId[];
  writeKeys: ReturnType<typeof writeKeysForLists>;
  skippedLists: SkippedPressList[];
  documents: Set<string>;
  trees: PressTarget[];
};

function namedDrafts(scope: PressAction["scope"]): readonly DraftId[] {
  switch (scope.kind) {
    case "turn":
    case "draft":
      return [scope.draft];
    case "work":
      return scope.drafts;
    case "change":
    case "document": {
      const item = parseDraftItemKey(scope.item);
      return item ? [item.draftId] : [];
    }
  }
}

export async function planPress(
  db: Database,
  rooms: Pick<DocumentRooms<DrizzleDb>, "loaded" | "flush">,
  envelope: CommandEnvelope,
  input: PlanInput,
): Promise<PressPlan> {
  const tx = currentDrizzleDb(db);
  const scope =
    input.kind === "review"
      ? input.action.scope
      : input.kind === "undo"
        ? input.pressed.scope
        : null;
  const ids =
    input.kind === "restore"
      ? input.drafts
      : namedDrafts(input.kind === "review" ? input.action.scope : input.pressed.scope);
  const permission =
    (input.kind === "undo"
      ? input.pressed.verdict
      : input.kind === "review"
        ? input.action.verdict
        : "restore") === "apply"
      ? "canApply"
      : "canDiscard";
  const [access, living] = await Promise.all([
    scopeAccess(db, envelope.projectId, envelope.accountId),
    ids.length
      ? tx
          .select({ id: drafts.id })
          .from(drafts)
          .where(
            and(
              inArray(drafts.id, ids),
              eq(drafts.projectId, envelope.projectId),
              isNull(drafts.deletedAt),
              scope?.kind === "work" ? eq(drafts.workId, scope.work) : undefined,
            ),
          )
          .orderBy(asc(drafts.id))
      : [],
  ]);
  const draftIds = living.map(({ id }) => id as DraftId);
  const byProject = new Map<ProjectId, DraftId[]>();
  const nodes = new Map<string, string>();
  let candidates: List[];
  const projectLists = (projects: readonly ProjectId[]) =>
    projects.length === 0
      ? []
      : tx
          .select({ id: treeLists.id, projectId: treeLists.projectId })
          .from(treeLists)
          .where(inArray(treeLists.projectId, projects))
          .orderBy(asc(treeLists.projectId));
  if (input.kind === "undo") {
    const changed = [
      ...new Set([...input.pressed.documents, ...input.pressed.items.map(({ node }) => node)]),
    ];
    const rows = changed.length
      ? await tx
          .select({ node: treeNodeIds.id, id: treeLists.id, projectId: treeLists.projectId })
          .from(treeNodeIds)
          .innerJoin(treeLists, eq(treeLists.id, treeNodeIds.listId))
          .where(inArray(treeNodeIds.id, changed))
          .orderBy(asc(treeLists.id))
      : [];
    for (const { node, id } of rows) nodes.set(node, id);
    candidates = [...new Map(rows.map((row) => [row.id, row])).values()];
  } else if (input.kind === "restore") {
    const touched = await Promise.all(
      draftIds.map((draft) => listsTouchedByTurn(tx, input.turn, draft)),
    );
    for (const [i, lists] of touched.entries()) {
      for (const { projectId } of lists) {
        const earlier = byProject.get(projectId) ?? [];
        earlier.push(draftIds[i] as DraftId);
        byProject.set(projectId, earlier);
      }
    }
    candidates = await projectLists([...byProject.keys()]);
  } else {
    const { listId, scope } = input.action;
    const broad = !listId && (scope.kind === "draft" || scope.kind === "work");
    const projects = broad ? [...access.keys()] : [envelope.projectId];
    await saveLoadedForks(
      tx,
      rooms,
      draftIds,
      [...access].flatMap(([project, rights]) =>
        rights[permission] && (listId || projects.includes(project)) ? [project] : [],
      ),
      listId,
    );
    candidates = listId
      ? await tx
          .select({ id: treeLists.id, projectId: treeLists.projectId })
          .from(treeLists)
          .where(eq(treeLists.id, listId))
      : await projectLists(
          broad
            ? (await listsHoldingDrafts(tx, draftIds)).map(({ projectId }) => projectId)
            : projects,
        );
  }
  const targets: PressTarget[] = [];
  const skippedLists: SkippedPressList[] = [];
  for (const { id, projectId } of candidates) {
    const rights = projectId ? access.get(projectId) : undefined;
    if (projectId && rights?.[permission]) {
      targets.push({
        id,
        list: { kind: "project", projectId },
        drafts: byProject.get(projectId) ?? draftIds,
      });
    } else {
      skippedLists.push({ listId: id, reason: rights ? "read-only" : "unavailable" });
    }
  }
  const documents = new Set<string>();
  let trees: PressTarget[] = [];
  if (input.kind === "undo") {
    const allowed = new Set(targets.map(({ id }) => id));
    for (const document of input.pressed.documents) {
      const id = nodes.get(document);
      if (id && allowed.has(id)) documents.add(document);
    }
    const treeIds = new Set(
      input.pressed.items.filter(({ tree }) => tree).map(({ node }) => nodes.get(node)),
    );
    trees = targets.filter(({ id }) => treeIds.has(id));
  }

  return {
    targets,
    drafts: draftIds,
    writeKeys: writeKeysForLists(targets.map(({ list }) => list)),
    skippedLists,
    documents,
    trees,
  };
}

// A loaded fork saves on a debounce. Flush it before finding the lists that hold these drafts:
// typing the room already acknowledged can be waiting for its first pending row.
async function saveLoadedForks(
  tx: DrizzleDb,
  rooms: Pick<DocumentRooms<DrizzleDb>, "loaded" | "flush">,
  drafts: readonly DraftId[],
  projects: readonly ProjectId[],
  listId: string | undefined,
) {
  assertOutsideTransaction("Saving a press's loaded forks");
  if (!projects.length || !drafts.length) return;
  const forks = [...rooms.loaded()].flatMap((name) => {
    const room = parseLoroRoomName(name);
    return room?.kind === "fork" && drafts.includes(room.draftId) ? [room] : [];
  });
  if (!forks.length) return;
  const nodes = await tx
    .select({ id: treeNodeIds.id })
    .from(treeNodeIds)
    .innerJoin(treeLists, eq(treeLists.id, treeNodeIds.listId))
    .where(
      and(
        inArray(treeLists.projectId, projects),
        listId ? eq(treeLists.id, listId) : undefined,
        inArray(
          treeNodeIds.id,
          forks.map(({ documentId }) => documentId),
        ),
      ),
    );
  const included = new Set(nodes.map(({ id }) => id));
  for (const room of forks) if (included.has(room.documentId)) await rooms.flush(room);
}
