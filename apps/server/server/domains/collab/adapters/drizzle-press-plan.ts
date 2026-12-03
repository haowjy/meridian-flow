import { type DraftId, type ProjectId, parseDraftItemKey } from "@meridian/contracts";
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
import { type TreeList, writeKeysForLists } from "../../tree/index.js";
import { scopeAccess } from "./drizzle-draft-list-scopes.js";
import { listsHoldingDrafts, treeListsOfNodes } from "./drizzle-draft-tree-lists.js";

type ReviewAction = Extract<PressAction, { scope: PressScope }>;
type PlanInput =
  | { kind: "review"; action: ReviewAction }
  | { kind: "reply"; nodes: readonly string[]; drafts: readonly DraftId[] }
  | { kind: "undo"; pressed: PressResult; drafts?: readonly DraftId[] };

type List = { id: string; projectId: ProjectId | null };
type PressTarget = {
  id: string;
  list: TreeList;
  canApply: boolean;
};

export type PressPlan = {
  targets: PressTarget[];
  drafts: DraftId[];
  writeKeys: ReturnType<typeof writeKeysForLists>;
  skippedLists: SkippedPressList[];
  documents: Set<string>;
  liveDocuments: Set<string>;
  trees: PressTarget[];
};

function namedDrafts(scope: PressAction["scope"]): readonly DraftId[] {
  switch (scope.kind) {
    case "turn":
      return [];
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
    input.kind === "reply"
      ? input.drafts
      : input.kind === "undo" && input.drafts
        ? input.drafts
        : namedDrafts(input.kind === "review" ? input.action.scope : input.pressed.scope);
  const permission =
    (input.kind === "undo"
      ? input.pressed.verdict
      : input.kind === "review"
        ? input.action.verdict
        : "undo-reply") === "apply"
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
  const changed =
    input.kind === "reply"
      ? input.nodes
      : input.kind === "undo"
        ? [...new Set([...input.pressed.documents, ...input.pressed.items.map(({ node }) => node)])]
        : [];
  const reply =
    input.kind === "reply" || (input.kind === "undo" && input.pressed.verdict === "undo-reply");
  const byId = new Map<string, TreeList>();
  if (input.kind !== "review") {
    const rows = changed.length
      ? await tx
          .select({ node: treeNodeIds.id, id: treeLists.id, projectId: treeLists.projectId })
          .from(treeNodeIds)
          .innerJoin(treeLists, eq(treeLists.id, treeNodeIds.listId))
          .where(inArray(treeNodeIds.id, changed))
          .orderBy(asc(treeLists.id))
      : [];
    const lists = reply ? await treeListsOfNodes(db, changed) : new Map<string, TreeList>();
    for (const { node, id } of rows) {
      nodes.set(node, id);
      const list = lists.get(node);
      if (list) byId.set(id, list);
    }
    candidates = [...new Map(rows.map((row) => [row.id, row])).values()];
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
    const list = projectId ? { kind: "project" as const, projectId } : byId.get(id);
    if (!list) continue;
    const personal =
      list.kind === "account"
        ? list.userId === envelope.accountId
        : list.kind !== "project" && list.projectId === envelope.projectId;
    if (personal || rights?.[permission]) {
      targets.push({ id, list, canApply: personal || rights?.canApply === true });
    } else {
      skippedLists.push({ listId: id, reason: rights ? "read-only" : "unavailable" });
    }
  }
  const documents = new Set<string>();
  const liveDocuments = new Set<string>();
  const allowed = new Map(targets.map((target) => [target.id, target]));
  for (const [node, id] of nodes) {
    const target = allowed.get(id);
    if (!target) continue;
    documents.add(node);
    if (target.canApply) liveDocuments.add(node);
  }
  let trees: PressTarget[] = [];
  if (input.kind === "undo") {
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
    liveDocuments,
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
