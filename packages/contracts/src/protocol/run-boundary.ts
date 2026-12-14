import { z } from "zod";
import {
  type ModelResponse,
  modelResponseSchema,
  type ThreadUsage,
  type Turn,
  threadUsageSchema,
  turnSchema,
} from "../threads/turn.js";
import { type AiWriteMode, aiWriteModeSchema } from "../works/ai-write-mode.js";

export const MESSAGES_HANDED_BACK_EVENT = "meridian.messages.handed_back" as const;
export const TURNS_FORGOTTEN_EVENT = "meridian.turns.forgotten" as const;
export const WRITE_MODE_SWITCHED_EVENT = "meridian.write_mode.switched" as const;
export const TURN_CREATED_EVENT = "meridian.turn.created" as const;
export const RUN_STATE_EVENT = "meridian.run_state" as const;
export const USAGE_EVENT = "meridian.usage" as const;
export const THREAD_BRANCHED_EVENT = "meridian.thread.branched" as const;

export type RunStartedMeta = {
  writeMode: AiWriteMode | null;
  retryOf?: string;
};

export type WriteModeSwitchedValue = {
  threadId: string;
  mode: AiWriteMode;
  controlId: string;
  turnId: string;
  prevTurnId: string | null;
  position: number;
};

const writeModeSwitchedSchema = z.object({
  mode: aiWriteModeSchema,
  controlId: z.string(),
  turnId: z.string(),
  prevTurnId: z.string().nullable(),
  position: z.number().int(),
});

export function readWriteModeSwitched(
  value: unknown,
): Pick<
  WriteModeSwitchedValue,
  "mode" | "controlId" | "turnId" | "prevTurnId" | "position"
> | null {
  const parsed = writeModeSwitchedSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const runStartedMetaSchema = z.object({
  writeMode: aiWriteModeSchema.nullable().optional(),
  retryOf: z.string().optional(),
});

const turnsForgottenSchema = z.object({
  turnIds: z.array(z.string()),
  byTurnId: z.string(),
  reason: z.enum(["retried", "forgotten"]),
});

const messagesHandedBackSchema = z.object({ userTurnIds: z.array(z.string()) });

export function readRunStartedMeta(rawEvent: unknown): {
  writeMode?: AiWriteMode | null;
  retryOf?: string;
} {
  const parsed = runStartedMetaSchema.safeParse(rawEvent);
  return parsed.success ? parsed.data : {};
}

export type MessagesHandedBackValue = { userTurnIds: string[] };

export function readMessagesHandedBack(value: unknown): MessagesHandedBackValue | null {
  const parsed = messagesHandedBackSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type TurnsForgottenValue = z.infer<typeof turnsForgottenSchema>;

export function readTurnsForgotten(value: unknown): TurnsForgottenValue | null {
  const parsed = turnsForgottenSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type TurnCreatedValue = { turn: Turn };

const turnCreatedSchema = z.object({ turn: turnSchema });

export function readTurnCreated(value: unknown): TurnCreatedValue | null {
  const parsed = turnCreatedSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const usageEventSchema = z.object({
  threadUsage: threadUsageSchema,
  response: modelResponseSchema.optional(),
});

export type UsageEventValue = z.infer<typeof usageEventSchema>;

export function readUsageEvent(value: unknown): UsageEventValue | null {
  const parsed = usageEventSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const threadBranchedSchema = z.object({
  activeLeafTurnId: z.string().nullable(),
  branchParentTurnId: z.string().nullable(),
});

export type ThreadBranchedValue = z.infer<typeof threadBranchedSchema>;

export function readThreadBranched(value: unknown): ThreadBranchedValue | null {
  const parsed = threadBranchedSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
