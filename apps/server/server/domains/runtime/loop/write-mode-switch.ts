import type { ThreadId, TurnId, WorkId } from "@meridian/contracts/runtime";
import type { BlockUpsertedRow, ThreadWorkBinding, Turn } from "@meridian/contracts/threads";
import type { AiWriteMode } from "@meridian/contracts/works";
import type { WorkRepository } from "../../projects/index.js";
import { writeModeSwitchMetadata } from "../../threads/index.js";
import { contentForBlockInput } from "./block-helpers.js";
import { createLocalTurn } from "./local-turn.js";

export interface WriteModeSwitchPort {
  setWorkDefault(workId: WorkId, mode: AiWriteMode, projectId: string): Promise<void>;
}

export function createWriteModeSwitchPort(deps: {
  works: Pick<WorkRepository, "setDefaultAiWriteMode">;
}): WriteModeSwitchPort {
  return {
    setWorkDefault: (workId, mode, projectId) =>
      deps.works.setDefaultAiWriteMode(workId, mode, projectId),
  };
}

export function writeModeSwitchTurn(input: {
  threadId: ThreadId;
  prevTurnId: TurnId | null;
  position: number;
  mode: AiWriteMode;
  controlMessageId: string;
  binding?: ThreadWorkBinding;
  textContent?: string;
}): { turn: Turn; block: BlockUpsertedRow } {
  const turn = {
    ...createLocalTurn({
      threadId: input.threadId,
      position: input.position,
      prevTurnId: input.prevTurnId,
      role: "system",
      origin: "system",
      status: "complete",
      writeMode: input.mode,
      metadata: writeModeSwitchMetadata({
        mode: input.mode,
        controlMessageId: input.controlMessageId,
        ...(input.binding ? { binding: input.binding } : {}),
      }),
    }),
    completedAt: new Date().toISOString(),
  };
  const block = contentForBlockInput({
    id: turn.id,
    turnId: turn.id,
    blockType: "text",
    textContent:
      input.textContent ?? `Write mode: ${input.mode === "direct" ? "auto-apply" : "draft"}`,
    sequence: 0,
    status: "complete",
  });
  return { turn, block };
}
