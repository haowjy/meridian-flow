import type { DraftId } from "@meridian/contracts";
import type { DraftHint } from "@meridian/contracts/protocol";
import type { WorkId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { drafts, works } from "@meridian/database/schema";
import { type AnyColumn, and, inArray, ne, or, sql } from "drizzle-orm";
import {
  draftOwnerSql,
  LineageDraftsUnavailableError,
  type OwnerIds,
  workDefaultDraftSql,
} from "../../../shared/draft-owner.js";
import {
  currentDrizzleDb,
  type DrizzleTransactionParticipant,
  enlistDrizzleTransactionParticipant,
  isInDrizzleTransaction,
  requireWriteKeys,
  runAfterDrizzleCommit,
  runInDrizzleTransaction,
  runInRootDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { confirmScopedEdits } from "../../../shared/edit-confirmation.js";
import { readOwners, WorkLifecycleUnavailableError } from "../../../shared/work-lifecycle.js";
import type { ProjectHintPort } from "../../context/ports/project-hints.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../observability/index.js";
import type { WorkDraftPendingCounts } from "../ports/work-draft-pending-counts.js";

export type WorkWriteSet = {
  works?: readonly WorkId[];
  lineages?: readonly string[];
  drafts?: readonly DraftId[];
};

export type WorkWriteOptions = {
  seam?: boolean;
  requireActive?: boolean;
};

export type WorkProjectionMutation = {
  touchWorks(workIds: readonly WorkId[], activityAt: Date): Promise<void>;
  prepareWrite(set: WorkWriteSet, options?: WorkWriteOptions): Promise<void>;
  ownersOf(set: WorkWriteSet): Promise<OwnerIds>;
  mutate<T>(
    set: WorkWriteSet & { projects: readonly string[] },
    operation: () => Promise<T>,
    options?: WorkWriteOptions,
  ): Promise<T>;
  recountAfterCommit(projectId: string, owners: OwnerIds): void;
  lifecycleChanged(work: { id: WorkId; projectId: string; draftId: string | null }): void;
  liveChangedUnder(draftIds: readonly string[]): void;
};

const WORKS_NOTICE_STATE = {};
type WorksNoticeState = {
  touchedWorkIds: Set<WorkId>;
  reconcileWorkIds: Set<WorkId>;
  reconcileRootIds: Set<string>;
  recountProjectIds: Set<string>;
  recountWorkIds: Set<WorkId>;
  recountRootIds: Set<string>;
  wakeDraftIds: Set<string>;
  wake: Map<string, DraftHint>;
};

export function createWorkProjectionMutation(input: {
  db: Database;
  draftOwnerHints: Pick<ProjectHintPort, "publishDraftHints">;
  pendingCounts: WorkDraftPendingCounts;
  eventSink?: EventSink;
}): WorkProjectionMutation {
  const worksNoticeParticipant: DrizzleTransactionParticipant<WorksNoticeState> = {
    key: WORKS_NOTICE_STATE,
    create: () => ({
      touchedWorkIds: new Set(),
      reconcileWorkIds: new Set(),
      reconcileRootIds: new Set(),
      recountProjectIds: new Set(),
      recountWorkIds: new Set(),
      recountRootIds: new Set(),
      wakeDraftIds: new Set(),
      wake: new Map(),
    }),
    fork: (parent) => ({
      touchedWorkIds: new Set(parent.touchedWorkIds),
      reconcileWorkIds: new Set(parent.reconcileWorkIds),
      reconcileRootIds: new Set(parent.reconcileRootIds),
      recountProjectIds: new Set(parent.recountProjectIds),
      recountWorkIds: new Set(parent.recountWorkIds),
      recountRootIds: new Set(parent.recountRootIds),
      wakeDraftIds: new Set(parent.wakeDraftIds),
      wake: new Map(parent.wake),
    }),
    merge(parent, child) {
      for (const workId of child.touchedWorkIds) parent.touchedWorkIds.add(workId);
      for (const workId of child.reconcileWorkIds) parent.reconcileWorkIds.add(workId);
      for (const root of child.reconcileRootIds) parent.reconcileRootIds.add(root);
      for (const id of child.recountProjectIds) parent.recountProjectIds.add(id);
      for (const workId of child.recountWorkIds) parent.recountWorkIds.add(workId);
      for (const root of child.recountRootIds) parent.recountRootIds.add(root);
      for (const id of child.wakeDraftIds) parent.wakeDraftIds.add(id);
      for (const [owner, hint] of child.wake) parent.wake.set(owner, hint);
      return parent;
    },
    async beforeCommit(state) {
      const unlocked = [...state.recountWorkIds].filter((id) => !state.reconcileWorkIds.has(id));
      const unlockedRoots = [...state.recountRootIds].filter(
        (root) => !state.reconcileRootIds.has(root),
      );
      await resolveWakes(state);
      if (unlocked.length || unlockedRoots.length) {
        const wake = new Map(state.wake);
        state.wake.clear();
        runAfterDrizzleCommit(() =>
          recountInRoot([...state.recountProjectIds], unlocked.sort(), unlockedRoots.sort(), wake),
        );
      }
      await reconcilePendingCounts(state);
    },
  };

  async function resolveWakes(state: WorksNoticeState): Promise<void> {
    const draftIds = [...state.wakeDraftIds];
    state.wakeDraftIds.clear();
    if (draftIds.length === 0) return;
    const rows = await currentDrizzleDb(input.db)
      .select({ id: drafts.id, projectId: drafts.projectId })
      .from(drafts)
      .where(inArray(drafts.id, draftIds));
    for (const row of rows) state.wake.set(row.id, draftHint(row.projectId, row.id));
  }

  async function recountInRoot(
    projects: string[],
    workIds: WorkId[],
    lineages: string[],
    wake: ReadonlyMap<string, DraftHint>,
  ): Promise<void> {
    try {
      const set = { works: workIds, lineages, projects };
      await runInRootDrizzleTransaction(
        input.db,
        () => {
          const state = worksNoticeState();
          for (const [owner, hint] of wake) state.wake.set(owner, hint);
          return mutation.mutate(set, async () => undefined);
        },
        { label: "work.recount", writeKeys: { projects } },
      );
    } catch (error) {
      if (input.eventSink)
        emitEvent(input.eventSink, {
          level: "error",
          source: "projects.work_projection",
          name: "recount.failed",
          payload: { workIds, lineages, ...unknownToEventPayload(error) },
        });
    }
  }

  function worksNoticeState(): WorksNoticeState {
    return enlistDrizzleTransactionParticipant(worksNoticeParticipant);
  }

  async function reconcilePendingCounts(state: WorksNoticeState): Promise<void> {
    const woken = new Map(state.wake);
    state.wake.clear();
    if (state.reconcileWorkIds.size === 0 && state.reconcileRootIds.size === 0) {
      input.draftOwnerHints.publishDraftHints([...woken.values()]);
      return;
    }
    const workIds = [...state.reconcileWorkIds].sort() as WorkId[];
    const rootThreadIds = [...state.reconcileRootIds].sort();
    state.reconcileWorkIds.clear();
    state.reconcileRootIds.clear();
    const tx = currentDrizzleDb(input.db);
    const draftCounts = await input.pendingCounts.countPendingByOwners({ workIds, rootThreadIds });
    const hints = woken;
    const wake = (projectId: string, draft: string) =>
      hints.set(draft, draftHint(projectId, draft));
    const perKey = (column: AnyColumn, keys: readonly string[], value: (key: string) => number) =>
      sql`(case ${column} ${sql.join(
        keys.map((key) =>
          column === works.id
            ? sql`when ${key}::uuid then ${value(key)}::integer`
            : sql`when ${key} then ${value(key)}::integer`,
        ),
        sql` `,
      )} end)`;
    if (draftCounts.length) {
      const byDraft = new Map(draftCounts.map((row) => [row.draftId, row]));
      const ids = [...byDraft.keys()];
      const documents = perKey(drafts.id, ids, (id) => byDraft.get(id)?.documents ?? 0);
      const folders = perKey(drafts.id, ids, (id) => byDraft.get(id)?.folders ?? 0);
      const movedDrafts = new Set(
        (
          await tx
            .update(drafts)
            .set({ pendingDocumentCount: documents, pendingFolderCount: folders })
            .where(
              and(
                inArray(drafts.id, ids),
                or(
                  ne(drafts.pendingDocumentCount, documents),
                  ne(drafts.pendingFolderCount, folders),
                ),
              ),
            )
            .returning({ id: drafts.id })
        ).map(({ id }) => id as string),
      );
      for (const row of draftCounts)
        if (movedDrafts.has(row.draftId)) wake(row.projectId, row.draftId);
    }
    if (workIds.length > 0) {
      const totals = new Map<string, { documents: number; folders: number }>();
      for (const row of draftCounts)
        if (row.workId) {
          const total = totals.get(row.workId) ?? { documents: 0, folders: 0 };
          totals.set(row.workId, {
            documents: total.documents + row.documents,
            folders: total.folders + row.folders,
          });
        }
      const documents = perKey(works.id, workIds, (id) => totals.get(id)?.documents ?? 0);
      const folders = perKey(works.id, workIds, (id) => totals.get(id)?.folders ?? 0);
      const movedWorks = await tx
        .update(works)
        .set({
          pendingDocumentCount: documents,
          pendingFolderCount: folders,
          entityRevision: sql`${works.entityRevision} + 1`,
        })
        .where(
          and(
            inArray(works.id, workIds),
            or(ne(works.pendingDocumentCount, documents), ne(works.pendingFolderCount, folders)),
          ),
        )
        .returning({ projectId: works.projectId, draftId: workDefaultDraftSql() });
      for (const work of movedWorks) if (work.draftId) wake(work.projectId, work.draftId);
    }
    input.draftOwnerHints.publishDraftHints([...hints.values()]);
  }

  async function resolveOwners(set: WorkWriteSet) {
    const draftIds = [...new Set(set.drafts ?? [])];
    const named = draftOwnerSql();
    const owned =
      draftIds.length === 0
        ? []
        : await currentDrizzleDb(input.db)
            .select({
              projectId: drafts.projectId,
              workId: named.workId,
              rootThreadId: named.rootThreadId,
            })
            .from(drafts)
            .where(inArray(drafts.id, draftIds));
    const workIds = [
      ...new Set([
        ...(set.works ?? []),
        ...owned.flatMap(({ workId }) => (workId ? [workId as WorkId] : [])),
      ]),
    ].sort() as WorkId[];
    const rootIds = [
      ...new Set([
        ...(set.lineages ?? []),
        ...owned.flatMap(({ rootThreadId }) => (rootThreadId ? [rootThreadId] : [])),
      ]),
    ].sort();
    return { workIds, rootIds, drafts: owned };
  }

  async function prepareWrite(set: WorkWriteSet, options: WorkWriteOptions = {}): Promise<void> {
    if (!isInDrizzleTransaction()) {
      throw new Error("Work writes run inside a keyed transaction");
    }
    const { workIds, rootIds, drafts } = await resolveOwners(set);
    requireWriteKeys({ projects: drafts.map(({ projectId }) => projectId) });
    const owners = await readOwners(input.db, workIds, rootIds);
    if (options.seam) await confirmScopedEdits();
    requireWriteKeys({
      projects: [
        ...workIds.map((id) => owners.works.get(id)),
        ...rootIds.map((id) => owners.lineages.get(id)),
      ].flatMap((owner) => (owner?.projectId ? [owner.projectId] : [])),
    });
    if (options.requireActive) {
      for (const workId of workIds) {
        const work = owners.works.get(workId);
        if (work && work.state !== "active") {
          throw new WorkLifecycleUnavailableError(workId, work.state, work.handle);
        }
      }
      for (const root of rootIds) {
        if (owners.lineages.get(root)?.state !== "active") {
          throw new LineageDraftsUnavailableError(root);
        }
      }
    }
    const state = worksNoticeState();
    for (const workId of workIds) state.reconcileWorkIds.add(workId);
    for (const root of rootIds) state.reconcileRootIds.add(root);
  }

  const mutation: WorkProjectionMutation = {
    async touchWorks(workIds, activityAt) {
      await runInDrizzleTransaction(input.db, async () => {
        const state = worksNoticeState();
        const unique = [...new Set(workIds)].sort() as WorkId[];
        const untouched = unique.filter((workId) => !state.touchedWorkIds.has(workId));
        if (untouched.length === 0) return;
        const rows = await currentDrizzleDb(input.db)
          .update(works)
          .set({
            entityRevision: sql`${works.entityRevision} + 1`,
            updatedAt: sql`greatest(${works.updatedAt}, ${activityAt.toISOString()}::timestamptz)`,
          })
          .where(inArray(works.id, untouched))
          .returning({ id: works.id });
        for (const { id } of rows) state.touchedWorkIds.add(id as WorkId);
      });
    },
    prepareWrite,
    async ownersOf(set) {
      const { workIds, rootIds } = await resolveOwners(set);
      return { workIds, lineageRootIds: rootIds };
    },
    recountAfterCommit(projectId, { workIds, lineageRootIds }) {
      if (!workIds.length && !lineageRootIds.length) return;
      const state = worksNoticeState();
      state.recountProjectIds.add(projectId);
      for (const workId of workIds) state.recountWorkIds.add(workId as WorkId);
      for (const root of lineageRootIds) state.recountRootIds.add(root);
    },
    liveChangedUnder(draftIds) {
      const state = worksNoticeState();
      for (const draftId of draftIds) state.wakeDraftIds.add(draftId);
    },
    lifecycleChanged(work) {
      if (work.draftId)
        input.draftOwnerHints.publishDraftHints([draftHint(work.projectId, work.draftId)]);
    },
    async mutate(set, operation, options) {
      if (
        set.projects.length === 0 &&
        (set.works?.length || set.drafts?.length || set.lineages?.length)
      ) {
        throw new Error("A Work write set with Works, drafts, or lineages requires project IDs");
      }
      const writeKeys = { projects: set.projects };
      return runInDrizzleTransaction(input.db, { label: "work.mutate", writeKeys }, async () => {
        await prepareWrite(set, options);
        return operation();
      });
    },
  };
  return mutation;
}

function draftHint(projectId: string, draft: string): DraftHint {
  return { type: "draft-hint", projectId, draft };
}
