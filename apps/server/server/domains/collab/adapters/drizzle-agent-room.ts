import { DocumentNotFoundError } from "@meridian/agent-edit/integration";
import type { DocumentId, DraftId, LinkView } from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import { documents } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import type { DrizzleDb } from "../../../shared/drizzle-transaction.js";

export async function agentRoomFor(
  db: DrizzleDb,
  documentId: string,
  view: LinkView,
): Promise<DocumentRoom> {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, documentId as DocumentId), isNull(documents.contentPurgedAt)));
  if (!row) throw new DocumentNotFoundError(documentId);
  return view.kind === "draft"
    ? { kind: "fork", draftId: view.draftId as DraftId, documentId }
    : { kind: "live", documentId };
}
