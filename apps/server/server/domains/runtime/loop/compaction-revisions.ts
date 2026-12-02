import type { ThreadId } from "@meridian/contracts/runtime";
import type { Block, Turn } from "@meridian/contracts/threads";
import type { DocumentRevisions } from "../../context/index.js";
import type { AgentLineage } from "../../file-policy/index.js";
import {
  changedDocuments,
  collectRecordedDocuments,
  type DocumentTextPolicies,
  type RecordedDocuments,
} from "./compaction/elide.js";

export async function queryCompactionRevisions(input: {
  threadId: ThreadId;
  recorded: RecordedDocuments;
  revisions: DocumentRevisions;
  lineage?: AgentLineage;
}): Promise<Map<string, string | null>> {
  const documentIds = [
    ...new Set(
      [...input.recorded.values()].flatMap(
        (refs) => refs?.filter((ref) => ref.revision !== null).map((ref) => ref.documentId) ?? [],
      ),
    ),
  ];
  try {
    return await input.revisions.current({
      threadId: input.threadId,
      documentIds,
      lineage: input.lineage,
    });
  } catch {
    return new Map(documentIds.map((id) => [id, null]));
  }
}

export async function changedDocumentUris(input: {
  threadId: ThreadId;
  projection: { turns: readonly Turn[]; blocks: readonly Block[] };
  policies: DocumentTextPolicies;
  revisions: DocumentRevisions;
  lineage?: AgentLineage;
}): Promise<string[]> {
  const recorded = collectRecordedDocuments(
    input.projection.turns.map((turn) => ({
      turn,
      blocks: input.projection.blocks.filter((block) => block.turnId === turn.id),
    })),
    input.policies,
  );
  const current = await queryCompactionRevisions({
    threadId: input.threadId,
    recorded,
    lineage: input.lineage,
    revisions: input.revisions,
  });
  return [
    ...new Set(changedDocuments(recorded, current).flatMap((ref) => (ref.uri ? [ref.uri] : []))),
  ];
}
