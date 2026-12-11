import type { PromptBakeId } from "@meridian/contracts/runtime";
import type { PromptBake } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import type { CreatePromptBakeInput, PromptBakeRepository } from "../../ports/repositories.js";
import { mapPromptBake } from "./mappers.js";

export async function insertPromptBake(
  db: DrizzleDatabase,
  input: CreatePromptBakeInput,
): Promise<PromptBake> {
  const [row] = await currentDrizzleDb(db)
    .insert(schema.promptBakes)
    .values({
      ownerThreadId: input.ownerThreadId,
      agent: input.agent ?? null,
      workBinding: input.workBinding ?? null,
      staticSystemPrompt: input.staticSystemPrompt,
      dynamicSystemPrompt: input.dynamicSystemPrompt ?? null,
      bakedSkillSlugs: input.bakedSkillSlugs,
      bakedTools: input.bakedTools,
      bakedToolAccess: input.bakedToolAccess ?? null,
      bakedConnections: input.bakedConnections,
      contentHash: input.contentHash,
    })
    .returning();
  if (!row) throw new Error("Failed to create prompt bake");
  return mapPromptBake(row);
}

export async function findPromptBakeById(
  db: DrizzleDatabase,
  id: PromptBakeId,
): Promise<PromptBake | null> {
  const [row] = await currentDrizzleDb(db)
    .select()
    .from(schema.promptBakes)
    .where(eq(schema.promptBakes.id, id));
  return row ? mapPromptBake(row) : null;
}

export function createDrizzlePromptBakeRepository(db: DrizzleDatabase): PromptBakeRepository {
  return {
    create: (input) => insertPromptBake(db, input),
    findById: (id) => findPromptBakeById(db, id),
  };
}
