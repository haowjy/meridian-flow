import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documents } from "@meridian/database/schema";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import type { Scope } from "./scope.js";

const undoReceipt = z.object({
  deleteId: z.string(),
  chapter: z.string().nullable(),
  spans: z.array(
    z.object({
      blockId: z.string(),
      from: z.number(),
      to: z.number(),
      href: z.string(),
      fingerprint: z.string(),
    }),
  ),
});

type Receipt = z.output<typeof undoReceipt>;

function undoKey(scope: Scope) {
  return scope.destination.kind === "draft" ? scope.destination.draftId : "live";
}

const undoMetadata = z.object({ writingCommentUndo: z.record(z.string(), undoReceipt) });

export function receiptAt(metadata: unknown, scope: Scope): Receipt | null {
  const result = undoMetadata.safeParse(metadata);
  return result.success ? (result.data.writingCommentUndo[undoKey(scope)] ?? null) : null;
}

export async function storeReceipt(
  db: Database,
  scope: Scope,
  id: DocumentId,
  undo: Receipt | null,
) {
  const key = undoKey(scope);
  const entries = sql`coalesce(${documents.metadata}->'writingCommentUndo', '{}'::jsonb)`;
  const next = undo
    ? sql`${entries} || jsonb_build_object(${key}::text, ${JSON.stringify(undo)}::jsonb)`
    : sql`${entries} - ${key}::text`;
  await currentDrizzleDb(db)
    .update(documents)
    .set({ metadata: sql`jsonb_set(${documents.metadata}, '{writingCommentUndo}', ${next})` })
    .where(eq(documents.id, id));
}
