import { randomUUID } from "node:crypto";
import type {
  DocumentId,
  ProjectId,
  ThreadId,
  TreeListId,
  UserId,
  WorkId,
} from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import { formatWorkHandle, type WorkHandle } from "@meridian/contracts/works";
import type { Database } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  linkAheadRefs,
  projects,
  threads,
  threadWorks,
  treeLists,
  turns,
  users,
  works,
} from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import {
  createDrizzleDraftStore,
  createDrizzleDraftWriteBoundary,
} from "../domains/collab/adapters/drizzle-drafts.js";
import { createDrafts, type Drafts } from "../domains/collab/domain/drafts.js";
import type { Draft } from "../domains/collab/domain/ports/draft-store.js";
import { listIdOf } from "../domains/tree/index.js";
import { treeSeeder } from "./tree-seed.js";
import { createTestWorkProjectionMutation } from "./work-projection.js";
export type ScenarioSource = "space" | "home";

export type ScenarioWork = {
  id: WorkId;
  handle: WorkHandle;
  threadId: ThreadId;
  turnId: string;
  mode: "draft" | "direct";
};

export interface DraftTreeWorld {
  db: Database;
  project: {
    id: ProjectId;
    userId: UserId;
    sources: Record<ScenarioSource, TreeListId>;
  };
  drafts: Drafts;
  works(): readonly WorkId[];
  work(name: string, mode: "draft" | "direct"): Promise<ScenarioWork>;
  thread(work: ScenarioWork): Promise<ScenarioWork>;
  draftOf(work: ScenarioWork): Promise<Draft>;
  seedLive(path: string): Promise<DocumentId>;
  seedLiveFolder(path: string): Promise<string>;
  seedHidden(work: ScenarioWork, path: string): Promise<DocumentId>;
  seedAhead(path: string, options?: { settledTo?: DocumentId }): Promise<string>;
}

export function sourceOf(path: string): { scheme: ScenarioSource; rel: string } {
  const parsed = parseToolAddress(path);
  const source = parsed && sourcePathOf(parsed);
  if (!source) throw new Error(`Scenario path ${path} is not an address`);
  return { scheme: source.scheme as ScenarioSource, rel: source.path };
}

export async function accountUserSource(db: Database, userId: UserId): Promise<TreeListId> {
  const [source] = await db
    .select({ id: treeLists.id })
    .from(treeLists)
    .where(eq(treeLists.userId, userId))
    .limit(1);
  if (!source) throw new Error(`Account ${userId} has no home folder source`);
  return source.id;
}

export async function draftTreeWorld(
  db: Database,
  options: { account?: UserId } = {},
): Promise<DraftTreeWorld> {
  const userId = options.account ?? (randomUUID() as UserId);
  const projectId = randomUUID() as ProjectId;
  if (!options.account) {
    await db
      .insert(users)
      .values(conformanceUserValues(userId, `draft-tree-scenario-${userId.slice(0, 8)}`));
  }
  await db.insert(projects).values({
    id: projectId,
    userId,
    name: "Serial",
  });
  await db.insert(works).values({
    projectId,
    createdByUserId: userId,
    name: "No Work",
    isNoWork: true,
  });
  return draftTreeWorldOver(db, {
    id: projectId,
    userId,
    sources: {
      space: (await listIdOf(db, { kind: "project", projectId }))!,
      home: await accountUserSource(db, userId),
    },
  });
}

export function draftTreeWorldOver(
  db: Database,
  project: DraftTreeWorld["project"],
  existingWorks: readonly WorkId[] = [],
): DraftTreeWorld {
  const { id: projectId, userId, sources } = project;
  const drafts = createDrafts({
    store: createDrizzleDraftStore(db),
    boundary: createDrizzleDraftWriteBoundary(createTestWorkProjectionMutation(db)),
  });
  const madeWorks: WorkId[] = [...existingWorks];

  function locate(path: string) {
    const { scheme, rel } = sourceOf(path);
    return { sourceId: sources[scheme], rel };
  }

  const seeds = treeSeeder(db);

  async function insertThread(title: string, workId: WorkId, mode: ScenarioWork["mode"]) {
    const threadId = randomUUID() as ThreadId;
    const turnId = randomUUID();
    await db.insert(threads).values({
      id: threadId,
      projectId,
      createdByUserId: userId,
      rootThreadId: threadId,
      title,
      aiWriteMode: mode,
    });
    await db.insert(turns).values({
      id: turnId,
      threadId,
      position: 1,
      role: "assistant",
      origin: "assistant",
      status: "complete",
    });
    await db.insert(threadWorks).values({ threadId, workId, projectId });
    return { threadId, turnId };
  }

  async function draftOf(work: ScenarioWork): Promise<Draft> {
    const draft = await drafts.ofOwner({ kind: "work", workId: work.id });
    if (!draft) throw new Error(`Work ${work.id} names no draft`);
    return draft;
  }

  return {
    db,
    project,
    drafts,
    works: () => madeWorks,
    async work(name, mode) {
      const handle = formatWorkHandle(madeWorks.length + 1);
      const [work] = await db
        .insert(works)
        .values({ projectId, createdByUserId: userId, name, handle, defaultAiWriteMode: mode })
        .returning({ id: works.id });
      if (!work) throw new Error(`Work ${name} was not inserted`);
      const { threadId, turnId } = await insertThread(name, work.id, mode);
      madeWorks.push(work.id);
      return { id: work.id, handle, threadId, turnId, mode };
    },
    async thread(work) {
      const { threadId, turnId } = await insertThread(
        `${work.handle} (second)`,
        work.id,
        work.mode,
      );
      return { ...work, threadId, turnId };
    },
    draftOf,
    async seedLive(path) {
      const { sourceId, rel } = locate(path);
      return (await seeds.document(sourceId, rel)) as DocumentId;
    },
    async seedLiveFolder(path) {
      const { sourceId, rel } = locate(path);
      return seeds.folder(sourceId, rel);
    },
    async seedHidden(work, path) {
      const draft = await draftOf(work);
      const { sourceId, rel } = locate(path);
      return (await seeds.document(sourceId, rel, { view: { draft: draft.id } })) as DocumentId;
    },
    async seedAhead(path, aheadOptions = {}) {
      const { scheme, rel } = sourceOf(path);
      const aheadId = randomUUID();
      await db.insert(linkAheadRefs).values({
        aheadId,
        projectId,
        mount: scheme,
        path: rel,
        ...(aheadOptions.settledTo
          ? { settledDocumentId: aheadOptions.settledTo, settledAt: new Date() }
          : {}),
      });
      return aheadId;
    },
  };
}
