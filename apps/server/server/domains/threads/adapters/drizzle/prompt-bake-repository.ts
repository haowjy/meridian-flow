import type { PromptBakeId, UserId } from "@meridian/contracts/runtime";
import type { PromptBake } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import { hashPromptBakeBlob, splitBakeSystemPrompt } from "../../domain/prompt-bake-hash.js";
import type { CreatePromptBakeInput, PromptBakeRepository } from "../../ports/repositories.js";
import { mapPromptBake } from "./mappers.js";

export async function insertPromptBake(
  db: DrizzleDatabase,
  input: CreatePromptBakeInput,
  knownAccountId?: UserId,
): Promise<PromptBake> {
  const conn = currentDrizzleDb(db);
  let accountId = knownAccountId;
  if (!accountId) {
    const [owner] = await conn
      .select({ createdByUserId: schema.threads.createdByUserId })
      .from(schema.threads)
      .where(eq(schema.threads.id, input.ownerThreadId))
      .limit(1);
    if (!owner) throw new Error(`Thread not found: ${input.ownerThreadId}`);
    accountId = owner.createdByUserId;
  }
  const { staticSystemPrompt, dynamicSystemPrompt } = splitBakeSystemPrompt(
    input.composedSystemPrompt,
  );
  const contentBlobHash = hashPromptBakeBlob({
    staticSystemPrompt,
    agent: input.agent,
    bakedSkillSlugs: input.bakedSkillSlugs,
    bakedTools: input.bakedTools,
    bakedToolAccess: input.bakedToolAccess,
    bakedConnections: input.bakedConnections,
  });
  const contentValues: typeof schema.promptBakeContents.$inferInsert = {
    accountId,
    hash: contentBlobHash,
    staticSystemPrompt,
    agent: input.agent ?? null,
    bakedSkillSlugs: input.bakedSkillSlugs,
    bakedTools: input.bakedTools,
    bakedToolAccess: input.bakedToolAccess ?? null,
    bakedConnections: input.bakedConnections,
  };
  await conn
    .insert(schema.promptBakeContents)
    .values(contentValues)
    .onConflictDoNothing({
      target: [schema.promptBakeContents.accountId, schema.promptBakeContents.hash],
    });

  const [row] = await conn
    .insert(schema.promptBakes)
    .values({
      ownerThreadId: input.ownerThreadId,
      accountId,
      contentBlobHash,
      dynamicSystemPrompt,
      workBinding: input.workBinding ?? null,
      contentHash: input.contentHash,
    })
    .returning();
  if (!row) throw new Error("Failed to create prompt bake");

  return mapPromptBake(row, {
    ...contentValues,
    agent: contentValues.agent ?? null,
    bakedToolAccess: contentValues.bakedToolAccess ?? null,
    bakedConnections: contentValues.bakedConnections ?? [],
    createdAt: row.createdAt,
  });
}

export async function findPromptBakeById(
  db: DrizzleDatabase,
  id: PromptBakeId,
): Promise<PromptBake | null> {
  const [row] = await currentDrizzleDb(db)
    .select({
      bake: schema.promptBakes,
      content: schema.promptBakeContents,
    })
    .from(schema.promptBakes)
    .innerJoin(
      schema.promptBakeContents,
      and(
        eq(schema.promptBakes.accountId, schema.promptBakeContents.accountId),
        eq(schema.promptBakes.contentBlobHash, schema.promptBakeContents.hash),
      ),
    )
    .where(eq(schema.promptBakes.id, id));
  return row ? mapPromptBake(row.bake, row.content) : null;
}

export function createDrizzlePromptBakeRepository(db: DrizzleDatabase): PromptBakeRepository {
  return {
    create: (input) => insertPromptBake(db, input),
    findById: (id) => findPromptBakeById(db, id),
  };
}
