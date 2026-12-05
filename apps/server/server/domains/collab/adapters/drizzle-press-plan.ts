import type { DraftId, WorkId } from "@meridian/contracts";
import type { PressAction, PressScope, SkippedPressList } from "@meridian/contracts/drafts";
import { drafts, treeLists } from "@meridian/database/schema";
import { and, asc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { CommandEnvelope } from "../../../shared/commands/command-record.js";
import type { DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { writeKeysForLists } from "../../tree/index.js";
import type { scopeAccess } from "./drizzle-draft-list-scopes.js";
import { listsHoldingDrafts, type TreeListLocation } from "./drizzle-draft-tree-lists.js";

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
