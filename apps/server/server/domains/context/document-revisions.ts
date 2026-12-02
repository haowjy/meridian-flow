import type { DocumentId, ProjectId, ThreadId } from "@meridian/contracts/runtime";
import { chatOwner } from "../../shared/draft-owner.js";
import type { DocumentLinkScopes, EffectiveDocumentReader } from "../collab/index.js";
import type { AgentChain, AgentLineage, FileAccess, Principal } from "../file-policy/index.js";
import type { WorkRepository } from "../projects/index.js";
import type { ThreadRepository, ThreadWorksRepository } from "../threads/index.js";
import type { DocumentRevisions } from "./ports/document-revisions.js";

export function createDocumentRevisions(deps: {
  documents: Pick<EffectiveDocumentReader, "readEffectiveRevision">;
  links: Pick<DocumentLinkScopes, "within">;
  threads: Pick<ThreadRepository, "findById">;
  threadWorks: Pick<ThreadWorksRepository, "findPrimary">;
  works: Pick<WorkRepository, "findById">;
  fileAccess: Pick<FileAccess, "listAccess">;
  readAgentChain(lineage: AgentLineage): Promise<AgentChain>;
  lineageFor(threadId: ThreadId): Promise<AgentLineage>;
}): DocumentRevisions {
  return {
    current({ threadId, documentIds, lineage }) {
      return deps.links.within({ threadId, viewer: { threadId }, documentIds }, () =>
        currentIn(threadId, documentIds, lineage),
      );
    },
  };

  async function currentIn(
    threadId: ThreadId,
    documentIds: readonly string[],
    lineage?: AgentLineage,
  ) {
    const thread = await deps.threads.findById(threadId);
    const primary = await deps.threadWorks.findPrimary(threadId);
    const work = primary ? await deps.works.findById(primary.workId) : null;
    const revisions = new Map<string, string | null>();
    const valid = thread && !thread.deletedAt && work && !work.deletedAt;
    const decisions = valid
      ? await deps.fileAccess.listAccess(
          {
            accountId: thread.userId as Principal["accountId"],
            agent: {
              projectId: thread.projectId as ProjectId,
              chain: await deps.readAgentChain(lineage ?? (await deps.lineageFor(threadId))),
              draftOwner: {
                owner: chatOwner(thread, work),
                draftId: thread.draftId,
                handle: work.handle,
              },
              writeMode: thread.aiWriteMode,
            },
          },
          [...new Set(documentIds)] as DocumentId[],
        )
      : null;
    for (const documentId of new Set(documentIds)) {
      const at = decisions?.get(documentId as DocumentId)?.destination;
      revisions.set(
        documentId,
        at
          ? await deps.documents.readEffectiveRevision(
              at.kind === "draft"
                ? {
                    documentId: documentId as DocumentId,
                    threadId,
                    destination: "draft",
                    draft: at.draftId,
                  }
                : { documentId: documentId as DocumentId, threadId: null, destination: "live" },
            )
          : null,
      );
    }
    return revisions;
  }
}
