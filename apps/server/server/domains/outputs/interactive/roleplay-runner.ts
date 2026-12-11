import { randomUUID } from "node:crypto";
import {
  PLAY_SESSION_STATE_BYTES,
  type RoleplayTurnRequest,
  type RoleplayTurnResponse,
  roleplayState,
  roleplayStateDelta,
  roleplayTurn,
} from "@meridian/contracts/outputs";
import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import type { AssistantContentPart, Message, ToolUsePart } from "@meridian-flow/runtime/gateway";
import { createError } from "nitro/h3";
import { z } from "zod";
import type { ModelCall } from "../../runtime/index.js";
import type { PublishedOutput } from "../publication.js";
import { ensureSessionSize, type PlaySessions, requirePlayer } from "./play-sessions.js";
import { executeSnapshotTool, snapshotTools } from "./snapshot-tools.js";

const maxToolRounds = 4;
const maxToolsPerRound = 4;
const maxTurns = 60;

const replyEnvelope = z.strictObject({
  reply: roleplayTurn.shape.content.trim().min(1),
  stateDelta: roleplayStateDelta.optional(),
});

function readReply(text: string) {
  let value: unknown;
  if (text.startsWith("{")) {
    try {
      value = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  const envelope = replyEnvelope.safeParse(value);
  if (envelope.success) return envelope.data;
  if (!replyEnvelope.shape.reply.safeParse(text).success)
    throw createError({ statusCode: 502, message: "The roleplay model did not reply" });
  return { reply: text };
}

type Turn = RoleplayTurnResponse["turns"][number];
type PlayerState = Omit<z.infer<typeof roleplayState>, "turns">;

const assistantTurn = (content: string): Turn => ({ role: "assistant", content });
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

function fitReply(reply: string, budget: number): string {
  if (jsonBytes(reply) - 2 <= budget) return reply;
  let bytes = Buffer.byteLength("…");
  let end = 0;
  for (const character of reply) {
    bytes += jsonBytes(character) - 2;
    if (bytes > budget) break;
    end += character.length;
  }
  return `${reply.slice(0, end)}…`;
}

function fitTurn(
  state: PlayerState,
  history: Turn[],
  userTurn: Turn,
  reply: string,
  proposedDelta: RoleplayTurnResponse["stateDelta"],
): RoleplayTurnResponse {
  // Preflight leaves room for at least the ellipsis. A model delta is optional;
  // keep the reply ahead of a delta that won't fit alongside it.
  const latest = [userTurn, assistantTurn(reply)];
  let bytes = jsonBytes({ ...state, ...proposedDelta, turns: latest });
  const stateDelta = bytes <= PLAY_SESSION_STATE_BYTES ? proposedDelta : {};
  if (bytes > PLAY_SESSION_STATE_BYTES) {
    const baselineBytes = jsonBytes({ ...state, turns: [userTurn, assistantTurn("")] });
    latest[1] = assistantTurn(fitReply(reply, PLAY_SESSION_STATE_BYTES - baselineBytes));
    bytes = jsonBytes({ ...state, turns: latest });
  }

  let first = history.length;
  while (first >= 2) {
    bytes += 2 + jsonBytes(history[first - 2]) + jsonBytes(history[first - 1]);
    if (bytes > PLAY_SESSION_STATE_BYTES) break;
    first -= 2;
  }
  return { turns: [...history.slice(first), ...latest], stateDelta };
}

export function createRoleplayRunner(db: Database, sessions: PlaySessions, modelCall: ModelCall) {
  const running = new Set<string>();
  return async (
    published: PublishedOutput,
    sessionId: string,
    actor: UserId | undefined,
    { message }: RoleplayTurnRequest,
    signal?: AbortSignal,
  ): Promise<RoleplayTurnResponse> => {
    const userId = requirePlayer(actor);
    // Flow runs one server replica. Don't hold a DB connection while generating.
    if (running.has(sessionId)) {
      await sessions.get(published, "roleplay", sessionId, { userId });
      throw createError({
        statusCode: 409,
        message: "This Play Session already has a turn running",
      });
    }
    running.add(sessionId);
    try {
      const session = await sessions.get(published, "roleplay", sessionId, { userId });
      const { turns: history, ...state } = roleplayState.parse(session.state);
      if (history.length >= maxTurns * 2)
        throw createError({
          statusCode: 409,
          message: "This Play Session has reached its turn limit",
        });
      const userTurn: Turn = { role: "user", content: message };
      ensureSessionSize({ ...state, turns: [userTurn, assistantTurn("…")] });
      const messages: Message[] = [
        {
          role: "system",
          content: [
            {
              type: "text",
              text:
                "Run a fictional roleplaying scene for the player. Use the snapshot tools to consult the published canon; they cannot change it. " +
                "Keep canon separate from changes in this player's session. Reply in plain text, or return a JSON object with a string reply and optional stateDelta. " +
                "State delta fields replace the corresponding current fields: character (object), inventory (array), worldDelta (object). " +
                `Current player state: ${JSON.stringify(state)}`,
            },
          ],
        },
        ...[...history, userTurn].map(({ role, content }) => ({
          role,
          content: [{ type: "text" as const, text: content }],
        })),
      ];
      const owner = { userId, playSessionId: sessionId, turnId: randomUUID() };
      for (let round = 0; round <= maxToolRounds; round++) {
        const allowTools = round < maxToolRounds;
        const call = await modelCall({
          owner,
          responseId: randomUUID(),
          funding: "writer_credits",
          request: {
            messages,
            tools: allowTools ? snapshotTools : undefined,
            promptCacheRetention: "none",
            signal,
          },
        });
        if (call.kind === "credits_exhausted")
          throw createError({ statusCode: 402, message: "Your credits are used up" });
        if (call.kind === "byo_unavailable")
          throw createError({ statusCode: 502, message: call.message });
        if (
          call.error ||
          !call.result ||
          !["end_turn", "stop_sequence", "tool_use"].includes(call.result.finishReason ?? "")
        )
          throw createError({
            statusCode: 502,
            message: "The roleplay model could not finish this turn",
          });
        const content = call.result.content.filter(
          (part): part is AssistantContentPart =>
            part.type === "text" || part.type === "reasoning" || part.type === "tool_use",
        );
        const tools = content.filter((part): part is ToolUsePart => part.type === "tool_use");
        if (!tools.length) {
          const { reply, stateDelta = {} } = readReply(
            content
              .map((part) => (part.type === "text" ? part.text : ""))
              .join("")
              .trim(),
          );
          const result = fitTurn(state, history, userTurn, reply, stateDelta);
          await sessions.save(session, { ...state, ...result.stateDelta, turns: result.turns });
          return result;
        }
        if (!allowTools || tools.length > maxToolsPerRound)
          throw createError({
            statusCode: 502,
            message: "The roleplay model exceeded its tool limit",
          });
        const results = await Promise.all(
          tools.map((tool) => executeSnapshotTool(db, session.snapshotId, tool)),
        );
        messages.push({ role: "assistant", content }, { role: "tool", content: results });
      }
      throw new Error("Roleplay tool loop did not finish");
    } finally {
      running.delete(sessionId);
    }
  };
}
