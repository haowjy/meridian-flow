import type { Database } from "@meridian/database";
import { NO_PROJECT_HINTS } from "../../../test-support/project-hints.js";
import { createTestWorkProjectionMutation } from "../../../test-support/work-projection.js";
import { createDrizzleLineageScratchLifecycle } from "../../context/index.js";
import { createLocalFileAccessChanges } from "../../file-policy/index.js";
import { createDrizzleTreeListStore } from "../../tree/adapters/drizzle-tree-list-store.js";
import {
  createDrizzleProjectBootstrapRepository,
  type ProjectBootstrapRepository,
} from "../adapters/drizzle-project-bootstrap.js";
import {
  createDrizzleProjectRepository,
  type DrizzleProjectRepositoryDeps,
} from "../adapters/project-repository/drizzle.js";
import { createDrizzleWorkRepository } from "../adapters/work-repository/drizzle.js";

export function createProjectRepositoryForTest(
  deps: Omit<DrizzleProjectRepositoryDeps, "ensureNoWork" | "fileAccessChanges" | "treeLists"> &
    Partial<Pick<DrizzleProjectRepositoryDeps, "ensureNoWork" | "fileAccessChanges">>,
) {
  return createDrizzleProjectRepository({
    db: deps.db as Database,
    treeLists: testTreeLists(deps.db),
    ensureNoWork: deps.ensureNoWork ?? (async () => undefined),
    fileAccessChanges: deps.fileAccessChanges ?? createLocalFileAccessChanges(),
  });
}

export function createProjectWorkRepositoriesForTest(db: Database) {
  const fileAccessChanges = createLocalFileAccessChanges();
  const works = createDrizzleWorkRepository({
    db,
    projectionMutation: createTestWorkProjectionMutation(db),
    fileAccessChanges,
    lineageScratch: createDrizzleLineageScratchLifecycle(db),
    hints: NO_PROJECT_HINTS,
  });
  return {
    works,
    projects: createDrizzleProjectRepository({
      db,
      treeLists: testTreeLists(db),
      fileAccessChanges,
      ensureNoWork: (projectId) => works.ensureNoWork(projectId),
    }),
  };
}

export function createProjectBootstrapRepositoryForTest(
  deps: Omit<Parameters<typeof createDrizzleProjectBootstrapRepository>[0], "projects">,
): ProjectBootstrapRepository {
  const { projects } = createProjectWorkRepositoriesForTest(deps.db);
  return createDrizzleProjectBootstrapRepository({ ...deps, projects });
}

function testTreeLists(db: Database) {
  return createDrizzleTreeListStore({
    db,
    arrivals: {
      settleArrivals: async () => 0,
      settleDraftChanges: async () => {},
    },
  });
}
