import type { DraftCounts } from "@meridian/contracts/drafts";
import type { ProjectId, UserId, WorkId } from "@meridian/contracts/runtime";
import type {
  NamedWorkCatalogEntry,
  NoWorkCatalogEntry,
  WorksSnapshot,
} from "@meridian/contracts/works";
import { canViewWork } from "../../shared/space-visibility.js";
import type { ProjectRepository } from "./ports/project-repository.js";
import type { WorkRepository } from "./ports/work-repository.js";
import { requireSpaceRole } from "./project-access.js";

export async function listWorkCatalog(
  deps: {
    projects: ProjectRepository;
    countReadableByWork(
      workIds: readonly WorkId[],
      actor: UserId,
    ): Promise<ReadonlyMap<WorkId, DraftCounts>>;
    works: Pick<
      WorkRepository,
      "readSnapshot" | "snapshotIdentity" | "listByProject" | "findNoWork"
    >;
  },
  input: { projectId: ProjectId; userId: UserId },
  requestId = crypto.randomUUID(),
): Promise<WorksSnapshot> {
  return deps.works.readSnapshot(async () => {
    const { role } = await requireSpaceRole(
      { projects: deps.projects },
      input.projectId,
      input.userId,
      "read",
    );
    const identity = await deps.works.snapshotIdentity(input.projectId);
    const showWorks = canViewWork(role);
    const [works, noWork] = await Promise.all([
      showWorks
        ? deps.works.listByProject(input.projectId, { includeDeleted: true, lifecycle: "all" })
        : Promise.resolve([]),
      deps.works.findNoWork(input.projectId),
    ]);
    if (!noWork) throw new Error(`Project ${input.projectId} is missing No Work`);
    const counts = await deps.countReadableByWork(
      works.map(({ id }) => id),
      input.userId,
    );
    const empty = { pendingDocumentCount: 0, pendingFolderCount: 0 };
    return {
      projectId: input.projectId,
      ...identity,
      requestId,
      works: works.map((work): NamedWorkCatalogEntry => {
        if (work.isNoWork || work.handle === null) {
          throw new Error(`Named Work catalog included locked Work ${work.id}`);
        }
        return { ...work, ...(counts.get(work.id) ?? empty), isNoWork: false, handle: work.handle };
      }),
      noWork: { ...noWork, isNoWork: true, handle: null } satisfies NoWorkCatalogEntry,
    };
  });
}
