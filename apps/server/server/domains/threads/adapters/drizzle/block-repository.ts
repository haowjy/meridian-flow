import * as schema from "@meridian/database/schema";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type {
  BlockRepository,
  CreateBlockInput,
  UpsertBlockInput,
} from "../../ports/repositories.js";
import { notHandedBackSql } from "./handed-back.js";
import { mapBlock } from "./mappers.js";

const inConversation = notHandedBackSql("turn_blocks.turn_id");

function blockValues(input: CreateBlockInput) {
  const textContent = input.textContent ?? null;
  return {
    ...(input.id ? { id: input.id } : {}),
    turnId: input.turnId,
    modelResponseId: input.responseId ?? null,
    blockType: input.blockType,
    sequence: input.sequence,
    provider: input.provider ?? null,
    providerData: input.providerData ?? null,
    content: input.content ?? null,
    modelText: textContent ?? "",
    compact: input.collapsedContent ?? "",
    executionSide: input.executionSide ?? null,
    status: input.status ?? "complete",
  };
}

export function createDrizzleBlockRepository(db: DrizzleDb): BlockRepository {
  return {
    async listToolBlocks(keys) {
      if (keys.length === 0) return [];
      const tuples = keys.map(({ turnId, toolCallId }) => sql`(${turnId}::uuid, ${toolCallId})`);
      const rows = await currentDrizzleDb(db)
        .select(schema.turnBlockReadColumns)
        .from(schema.turnBlocks)
        .where(
          and(
            inArray(schema.turnBlocks.blockType, ["tool_use", "tool_result"]),
            inConversation,
            sql`(${schema.turnBlocks.turnId}, ${schema.turnBlocks.content}->>'toolCallId') IN (${sql.join(tuples, sql`, `)})`,
          ),
        );
      return rows.map(mapBlock);
    },
    async create(input: CreateBlockInput) {
      const [row] = await currentDrizzleDb(db)
        .insert(schema.turnBlocks)
        .values(blockValues(input))
        .returning(schema.turnBlockReadColumns);
      if (!row) throw new Error("Failed to create block");
      return mapBlock(row);
    },
    async upsert(input: UpsertBlockInput) {
      const values = blockValues(input);
      const [row] = await currentDrizzleDb(db)
        .insert(schema.turnBlocks)
        .values(values)
        .onConflictDoUpdate({
          target: schema.turnBlocks.id,
          set: {
            turnId: values.turnId,
            modelResponseId: values.modelResponseId,
            blockType: values.blockType,
            sequence: values.sequence,
            provider: values.provider,
            providerData: values.providerData,
            content: values.content,
            modelText: values.modelText,
            compact: values.compact,
            executionSide: values.executionSide,
            status: values.status,
          },
        })
        .returning(schema.turnBlockReadColumns);
      if (!row) throw new Error("Failed to upsert block");
      return mapBlock(row);
    },
    async replaceExisting(input) {
      const [row] = await currentDrizzleDb(db)
        .update(schema.turnBlocks)
        .set({
          content: input.content ?? null,
          status: input.status ?? "complete",
        })
        .where(
          and(
            eq(schema.turnBlocks.id, input.id),
            eq(schema.turnBlocks.turnId, input.turnId),
            eq(schema.turnBlocks.sequence, input.sequence),
            eq(schema.turnBlocks.blockType, input.blockType),
          ),
        )
        .returning(schema.turnBlockReadColumns);
      return row ? mapBlock(row) : null;
    },
    async findById(id) {
      const [row] = await currentDrizzleDb(db)
        .select(schema.turnBlockReadColumns)
        .from(schema.turnBlocks)
        .where(and(eq(schema.turnBlocks.id, id), inConversation));
      return row ? mapBlock(row) : null;
    },
    async listByIds(ids) {
      if (ids.length === 0) return [];
      const rows = await currentDrizzleDb(db)
        .select(schema.turnBlockReadColumns)
        .from(schema.turnBlocks)
        .where(and(inArray(schema.turnBlocks.id, [...ids]), inConversation));
      return rows.map(mapBlock);
    },
    async listByTurn(turnId) {
      const rows = await currentDrizzleDb(db)
        .select(schema.turnBlockReadColumns)
        .from(schema.turnBlocks)
        .where(and(eq(schema.turnBlocks.turnId, turnId), inConversation))
        .orderBy(asc(schema.turnBlocks.sequence));
      return rows.map(mapBlock);
    },
    async listByTurnIds(turnIds) {
      if (turnIds.length === 0) return [];
      const rows = await currentDrizzleDb(db)
        .select(schema.turnBlockReadColumns)
        .from(schema.turnBlocks)
        .where(and(inArray(schema.turnBlocks.turnId, [...turnIds]), inConversation))
        .orderBy(asc(schema.turnBlocks.turnId), asc(schema.turnBlocks.sequence));
      return rows.map(mapBlock);
    },
    async listByThread(threadId) {
      const rows = await currentDrizzleDb(db)
        .select({ block: schema.turnBlockReadColumns })
        .from(schema.turnBlocks)
        .innerJoin(schema.turns, eq(schema.turnBlocks.turnId, schema.turns.id))
        .where(and(eq(schema.turns.threadId, threadId), inConversation))
        .orderBy(asc(schema.turns.position), asc(schema.turnBlocks.sequence));
      return rows.map((row) => mapBlock(row.block));
    },
  };
}
