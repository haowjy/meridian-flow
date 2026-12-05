import { type DocumentId, type DraftId, parseLinkRef, type WorkId } from "@meridian/contracts";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { PressAction, PressScope, SkippedPressList } from "@meridian/contracts/drafts";
import { drafts, treeLists } from "@meridian/database/schema";
import {
  type ChangeSelection,
  changedBlocks,
  readDocument,
  type ShapeBlock,
  selectChanges,
} from "@meridian/document-model";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import { nodeOf } from "@meridian/loro-prosemirror";
import { occurrenceIdentity, walkLinkOccurrences } from "@meridian/markup/links";
import { LIVE, pathOf, pendingRecords } from "@meridian/project-tree";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Schema } from "prosemirror-model";
import type { CommandEnvelope } from "../../../shared/commands/command-record.js";
import type { DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { commentOwnership, type TreeListStore, writeKeysForLists } from "../../tree/index.js";
import type { scopeAccess } from "./drizzle-draft-list-scopes.js";
import {
  type DraftTreeList,
  listsHoldingDrafts,
  type TreeListLocation,
} from "./drizzle-draft-tree-lists.js";

export type ReviewAction = Extract<PressAction, { scope: PressScope }>;
export type PressAccess = Awaited<ReturnType<typeof scopeAccess>>;
type Permission = "canApply" | "canDiscard";

export async function livingDrafts(
  tx: DrizzleDb,
  envelope: CommandEnvelope,
  ids: readonly DraftId[],
  work?: WorkId,
): Promise<DraftId[]> {
  if (!ids.length) return [];
  const living = await tx
    .select({ id: drafts.id })
    .from(drafts)
    .where(
      and(
        inArray(drafts.id, ids),
        eq(drafts.projectId, envelope.projectId),
        isNull(drafts.deletedAt),
        work ? eq(drafts.workId, work) : undefined,
      ),
    )
    .orderBy(asc(drafts.id));
  return living.map(({ id }) => id as DraftId);
}

export async function reviewLists(
  tx: DrizzleDb,
  draftIds: readonly DraftId[],
  listId?: string,
): Promise<TreeListLocation[]> {
  const projects = listId
    ? []
    : (await listsHoldingDrafts(tx, draftIds)).map(({ projectId }) => projectId);
  if (!listId && projects.length === 0) return [];
  const rows = await tx
    .select({ id: treeLists.id, projectId: treeLists.projectId })
    .from(treeLists)
    .where(
      and(
        isNotNull(treeLists.projectId),
        listId ? eq(treeLists.id, listId) : inArray(treeLists.projectId, projects),
      ),
    )
    .orderBy(asc(treeLists.projectId));
  return rows.flatMap(({ id, projectId }) =>
    projectId ? [{ id, list: { kind: "project", projectId } }] : [],
  );
}

export function admit(
  envelope: CommandEnvelope,
  access: PressAccess,
  drafts: DraftId[],
  candidates: Iterable<TreeListLocation>,
  permission: (id: string) => Permission,
  nodes: ReadonlyMap<string, TreeListLocation> = new Map(),
) {
  const targets = new Map<string, TreeListLocation>();
  const skippedLists: SkippedPressList[] = [];
  for (const [id, target] of new Map(
    [...candidates].map((candidate) => [candidate.id, candidate]),
  )) {
    const { list } = target;
    const rights = list.kind === "project" ? access.get(list.projectId) : undefined;
    const personal =
      list.kind === "account"
        ? list.userId === envelope.accountId
        : list.kind !== "project" && list.projectId === envelope.projectId;
    if (personal || rights?.[permission(id)]) targets.set(id, target);
    else skippedLists.push({ listId: id, reason: rights ? "read-only" : "unavailable" });
  }
  return {
    targets: [...targets.values()],
    drafts,
    writeKeys: writeKeysForLists([...targets.values()].map(({ list }) => list)),
    skippedLists,
    nodes: new Map([...nodes].filter(([, { id }]) => targets.has(id))),
  };
}

export type PressPlan = ReturnType<typeof admit>;

export async function commentPrerequisites(
  deps: {
    tx: DrizzleDb;
    treeLists: Pick<TreeListStore, "read">;
    rooms: DocumentRooms<DrizzleDb>;
    schema: Schema;
  },
  input: {
    list: DraftTreeList;
    draftId: DraftId;
    item?: DocumentId;
    discard: boolean;
    selection: ChangeSelection;
    texts: readonly DocumentId[];
  },
) {
  const { list, draftId, item, discard, selection, texts } = input;
  const commentIds = await deps.treeLists.read({
    lists: [list],
    view: ([{ writer }]) => {
      const draft = writer.view({ draft: draftId });
      const live = writer.view(LIVE);
      return pendingRecords(writer.doc, draftId).flatMap((record) => {
        if (record.type !== "create" || record.kind !== "document" || live.nodes.has(record.node))
          return [];
        const node = draft.nodes.get(record.node);
        return node?.filetype === "markdown" &&
          classifyDocumentKind(pathOf(draft, node)) === "comment"
          ? [node.id as DocumentId]
          : [];
      });
    },
  });
  const chosen = new Map<DocumentId, ChangeSelection>(
    item ? (texts.includes(item) ? [[item, selection]] : []) : texts.map((id) => [id, "all"]),
  );
  const comments = new Set<DocumentId>();
  const requirements = new Map<DocumentId, Set<DocumentId>>();
  if (!commentIds.length) return { chosen, comments, requirements };
  const owned = new Map(
    (await commentOwnership(deps.tx, { comments: commentIds })).map(({ commentId, ownerId }) => [
      commentId,
      ownerId,
    ]),
  );
  const pending = new Set(commentIds);
  const pickedComment = item && pending.has(item) ? item : null;
  if (pickedComment) comments.add(pickedComment);
  const candidates = pickedComment
    ? texts.filter(
        (id) => id !== item && (!owned.has(pickedComment) || owned.get(pickedComment) === id),
      )
    : item
      ? texts.includes(item)
        ? [item]
        : []
      : texts.filter((id) => !pending.has(id));
  for (const owner of candidates) {
    const room = await deps.rooms.read({ kind: "fork", documentId: owner, draftId });
    try {
      const all = changedBlocks(room);
      if (!all.length) continue;
      const blocks = new Map<string, ShapeBlock>();
      const index = (nodes: readonly ShapeBlock[]) => {
        for (const node of nodes) {
          blocks.set(node.id, node);
          if (node.kind === "container") index(node.children);
        }
      };
      index(readDocument(room));
      const selected = new Set(selectChanges(all, selection));
      const linked = all.map((group) => ({
        group,
        targets: walkLinkOccurrences(
          group.blocks.flatMap((id) => {
            const node = blocks.get(id);
            return node ? [nodeOf(deps.schema, node)] : [];
          }),
        ).flatMap((occurrence) => {
          if (occurrence.kind !== "link") return [];
          const ref = parseLinkRef(occurrenceIdentity(occurrence));
          const target =
            ref?.kind === "doc"
              ? ref.documentId
              : ref?.kind === "ahead"
                ? ref.targetDocumentId
                : undefined;
          if (!target) return [];
          const comment = target as DocumentId;
          return pending.has(comment) && (!owned.has(comment) || owned.get(comment) === owner)
            ? [comment]
            : [];
        }),
      }));
      const needed = new Set<DocumentId>(pickedComment ? [pickedComment] : []);
      const anchored = new Set<(typeof all)[number]>();
      for (let grew = true; grew; ) {
        grew = false;
        for (const { group, targets } of linked) {
          if (!targets.length || anchored.has(group)) continue;
          if (
            !(pickedComment ? targets.includes(pickedComment) : selected.has(group)) &&
            !(discard && targets.some((comment) => needed.has(comment)))
          )
            continue;
          anchored.add(group);
          for (const comment of targets) {
            comments.add(comment);
            needed.add(comment);
            if (texts.includes(comment)) chosen.set(comment, "all");
          }
          grew = discard;
        }
      }
      if (anchored.size) {
        requirements.set(owner, needed);
        if (pickedComment || (discard && selection !== "all"))
          chosen.set(owner, [
            ...new Set([
              ...(pickedComment ? [] : selection === "all" ? [] : selection),
              ...[...anchored].flatMap(({ blocks }) => blocks),
            ]),
          ]);
      }
    } finally {
      room.free();
    }
  }
  return { chosen, comments, requirements };
}
