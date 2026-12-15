import { type AdmittedMessageBlock, blockPlainText } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { BlockUpsertedRow, JsonValue, OrchestratorEvent } from "@meridian/contracts/threads";
import type { DeliveryTransaction } from "../delivery/runtime-delivery.js";
import { type PersistenceDeps, persistAndAppendTurnStartEvents } from "../persistence.js";
import type { MessageDraft } from "../ports.js";
import { createLocalTurn } from "./local-turn.js";
import { writerUserTurnBlocks } from "./user-turn-blocks.js";

export async function persistWriterTurn(input: {
  persistence: PersistenceDeps;
  threadId: ThreadId;
  userTurnId: TurnId;
  userBlocks: readonly AdmittedMessageBlock[];
  userTurnMetadata?: JsonValue | null;
  seedBlocks?: BlockUpsertedRow[];
  origin: "system" | "writer";
  producer: DeliveryTransaction;
  draft: MessageDraft;
  editBranch?: {
    prevTurnId: TurnId | null;
    branchedEvent: (activeLeafTurnId: TurnId | null) => OrchestratorEvent;
  };
  afterTurnCreated?: (userTurnId: TurnId) => void;
}): Promise<ReturnType<typeof createLocalTurn>> {
  if (!input.editBranch) {
    await input.producer.materializePrefix();
  }
  const current = await input.persistence.repos.threads.findById(input.threadId);
  if (!current) throw new Error(`Thread not found: ${input.threadId}`);

  const prevTurnId = input.editBranch ? input.editBranch.prevTurnId : current.activeLeafTurnId;
  const persisted = await persistAndAppendTurnStartEvents(
    input.persistence,
    input.threadId,
    current.activeLeafTurnId,
    prevTurnId,
    async () => {
      const userTurn = createLocalTurn({
        id: input.userTurnId,
        threadId: input.threadId,
        position: 1,
        prevTurnId,
        role: "user",
        origin: input.origin,
        status: "complete",
        metadata: input.userTurnMetadata ?? null,
      });
      const blocks = writerUserTurnBlocks(userTurn.id, input.userBlocks);
      const userBlockCount = blocks.length;
      blocks.push(
        ...(input.seedBlocks ?? []).map((block, index) => ({
          ...block,
          turnId: userTurn.id,
          sequence: userBlockCount + index,
        })),
      );
      userTurn.blocks = blocks.map((block) => ({
        id: block.id,
        turnId: block.turnId,
        responseId: block.responseId ?? null,
        blockType: block.blockType,
        sequence: block.sequence,
        content: block.content,
        textContent: blockPlainText(block.blockType, block.content),
        provider: block.provider ?? null,
        status: block.status,
        createdAt: userTurn.createdAt,
      }));
      input.afterTurnCreated?.(userTurn.id);
      return {
        result: { userTurn },
        events: [
          ...(input.editBranch ? [input.editBranch.branchedEvent(userTurn.id)] : []),
          { type: "turn.created" as const, turn: userTurn },
          ...blocks.map((block) => ({ type: "block.upserted" as const, block })),
        ],
      };
    },
    {
      afterEvents: async () => {
        await input.producer.enqueue(input.draft);
      },
    },
  );
  return persisted.result.userTurn;
}
