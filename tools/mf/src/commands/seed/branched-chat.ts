import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { apiThreadForkPath } from "@meridian/contracts/protocol";
import { threadSchema } from "@meridian/contracts/threads";
import type { ExitCode } from "../../core/cli-error";
import type { CommandContext } from "../../core/command";
import { jsonResponse } from "../../core/session";
import { resolveProjectId } from "../project/resolve";
import { createThread } from "../thread/create";
import { finishResult, terminalResult } from "../thread/result";
import { sendMessage } from "../thread/send";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");

function readDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = path.join(REPO_ROOT, ".env.local");
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/u);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key !== "DATABASE_URL") continue;
    const raw = trimmed.slice(eq + 1).trim();
    return raw.replace(/^["']|["']$/gu, "");
  }
  throw new Error(`DATABASE_URL not found in environment or ${envPath}`);
}

type SqlClient = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Record<string, unknown>[]>;
  end(options?: { timeout?: number }): Promise<void>;
};

async function openDb(): Promise<SqlClient> {
  const req = createRequire(path.join(REPO_ROOT, "tools/dev/package.json"));
  const postgres = req("postgres") as (url: string, opts?: Record<string, unknown>) => SqlClient;
  return postgres(readDatabaseUrl(), { max: 2, onnotice: () => {} });
}

export async function runBranchedChatSeed(ctx: CommandContext): Promise<ExitCode> {
  const session = await ctx.session();
  const projectId = await resolveProjectId(session, "default");
  const progress = ctx.out.progressOnly();

  // 1. Linear control chat for side-by-side regression verification.
  const linearThread = await createThread(session, {
    project: projectId,
    title: "mf seed: linear-control",
  });
  const linearSend = await sendMessage(session, progress, {
    threadId: linearThread.id,
    text: "Linear control: summarize the prologue.",
    mock: { text: "Linear control reply: the prologue sets the autumn storm." },
    timeoutMs: 60_000,
    full: false,
  });
  finishResult(progress, linearSend);

  // 2. Main branched chat: start with a real opening exchange so Work, Agent, and bake are real.
  const branchedThread = await createThread(session, {
    project: projectId,
    title: "mf seed: branched-chat",
  });
  const rootV1Send = await sendMessage(session, progress, {
    threadId: branchedThread.id,
    text: "Root v1: outline the silver gate chapter.",
    mock: { text: "Root v1 reply: three beats at the silver gate." },
    timeoutMs: 60_000,
    full: false,
  });
  finishResult(progress, rootV1Send);

  // 3. Insert the branched turn tree directly in Postgres (edit endpoints land in the next phase).
  const rootV2UserId = randomUUID();
  const rootV2ReplyId = randomUUID();
  const compactionId = randomUUID();
  const midV1UserId = randomUUID();
  const failedAttemptId = randomUUID();
  const midV1ReplyId = randomUUID();
  const midV2UserId = randomUUID();
  const midV2ReplyId = randomUUID();

  const sql = await openDb();
  let rootV1UserId = "";
  let rootV1ReplyId = "";
  try {
    const [threadRow] = await sql`
      SELECT initial_prompt_bake_id, active_leaf_turn_id
      FROM threads
      WHERE id = ${branchedThread.id}::uuid
    `;
    const initialBakeId = (threadRow?.initial_prompt_bake_id as string | null) ?? null;
    const existingTurns = await sql`
      SELECT id, role, position
      FROM turns
      WHERE thread_id = ${branchedThread.id}::uuid
      ORDER BY position ASC
    `;
    rootV1UserId = String(existingTurns.find((row) => row.role === "user")?.id ?? "");
    rootV1ReplyId = String(existingTurns.find((row) => row.role === "assistant")?.id ?? "");
    const maxPos = Number(existingTurns.at(-1)?.position ?? 2);

    const insertTurn = async (input: {
      id: string;
      parentTurnId: string | null;
      position: number;
      role: "user" | "assistant" | "compaction";
      origin: "writer" | "assistant" | "system";
      status: "complete" | "error";
      promptBakeId?: string | null;
      compactionModel?: string | null;
      forgottenByTurnId?: string | null;
      error?: string | null;
      metadata?: Record<string, unknown> | null;
      text?: string;
      response?: { model: string; provider: string; inputTokens: number; outputTokens: number };
    }) => {
      const now = new Date();
      await sql`
        INSERT INTO turns (
          id, thread_id, parent_turn_id, position, prompt_bake_id, compaction_model,
          role, origin, status, forgotten_by_turn_id, error, metadata,
          total_input_tokens, total_output_tokens, total_cost_usd, response_count,
          created_at, completed_at
        ) VALUES (
          ${input.id}::uuid,
          ${branchedThread.id}::uuid,
          ${input.parentTurnId}::uuid,
          ${input.position},
          ${input.promptBakeId ?? null}::uuid,
          ${input.compactionModel ?? null},
          ${input.role},
          ${input.origin},
          ${input.status},
          ${input.forgottenByTurnId ?? null}::uuid,
          ${input.error ?? null},
          ${input.metadata ? JSON.stringify(input.metadata) : null}::jsonb,
          ${input.response?.inputTokens ?? 0},
          ${input.response?.outputTokens ?? 0},
          '0',
          ${input.response ? 1 : 0},
          ${now.toISOString()}::timestamptz,
          ${now.toISOString()}::timestamptz
        )
      `;
      if (input.text !== undefined) {
        await sql`
          INSERT INTO turn_blocks (
            id, turn_id, block_type, sequence, model_text, content, status
          ) VALUES (
            ${randomUUID()}::uuid,
            ${input.id}::uuid,
            'text',
            0,
            ${input.text},
            ${JSON.stringify({ text: input.text })}::jsonb,
            'complete'
          )
        `;
      }
      if (input.response) {
        await sql`
          INSERT INTO model_responses (
            id, turn_id, sequence, provider, model, price_source,
            input_tokens, output_tokens, cost_usd, request_message_count,
            request_started_at, predicted_cache_state, predicted_cache_reason
          ) VALUES (
            ${randomUUID()}::uuid,
            ${input.id}::uuid,
            0,
            ${input.response.provider},
            ${input.response.model},
            'computed',
            ${input.response.inputTokens},
            ${input.response.outputTokens},
            '0',
            1,
            ${now.toISOString()}::timestamptz,
            'warm',
            'reusable_prefix'
          )
        `;
      }
    };

    // Root sibling (v2 at parent_turn_id = NULL)
    await insertTurn({
      id: rootV2UserId,
      parentTurnId: null,
      position: maxPos + 1,
      role: "user",
      origin: "writer",
      status: "complete",
      text: "Root v2: open directly inside the silver gate courtyard.",
    });
    await insertTurn({
      id: rootV2ReplyId,
      parentTurnId: rootV2UserId,
      position: maxPos + 2,
      role: "assistant",
      origin: "assistant",
      status: "complete",
      text: "Root v2 reply: starting in media res inside the courtyard.",
      response: { model: "mock-model", provider: "mock", inputTokens: 120, outputTokens: 40 },
    });

    // Compaction turn before the mid-chat branch point
    await insertTurn({
      id: compactionId,
      parentTurnId: rootV2ReplyId,
      position: maxPos + 3,
      role: "compaction",
      origin: "system",
      status: "complete",
      promptBakeId: initialBakeId,
      compactionModel: "mock-model",
      metadata: {
        trigger: "manual",
        compactedThrough: { turnId: rootV2ReplyId },
      },
      text: "Compacted courtyard opening.",
    });

    // Mid-chat branch v1 (includes a forgotten failed attempt retried by midV1ReplyId)
    await insertTurn({
      id: midV1UserId,
      parentTurnId: compactionId,
      position: maxPos + 4,
      role: "user",
      origin: "writer",
      status: "complete",
      text: "Mid v1: add a rival at the fountain.",
    });
    await insertTurn({
      id: failedAttemptId,
      parentTurnId: midV1UserId,
      position: maxPos + 5,
      role: "assistant",
      origin: "assistant",
      status: "error",
      error: "Mock provider failure on mid v1",
    });
    await insertTurn({
      id: midV1ReplyId,
      parentTurnId: failedAttemptId,
      position: maxPos + 6,
      role: "assistant",
      origin: "assistant",
      status: "complete",
      metadata: { retryOf: failedAttemptId },
      text: "Mid v1 reply: Elder Mo steps out beside the fountain.",
      response: { model: "mock-model", provider: "mock", inputTokens: 200, outputTokens: 55 },
    });
    await sql`
      UPDATE turns
      SET forgotten_by_turn_id = ${midV1ReplyId}::uuid
      WHERE id = ${failedAttemptId}::uuid
    `;

    // Mid-chat branch v2 (sibling of midV1UserId under compactionId; becomes active leaf)
    await insertTurn({
      id: midV2UserId,
      parentTurnId: compactionId,
      position: maxPos + 7,
      role: "user",
      origin: "writer",
      status: "complete",
      text: "Mid v2: keep the courtyard silent and eerie.",
    });
    await insertTurn({
      id: midV2ReplyId,
      parentTurnId: midV2UserId,
      position: maxPos + 8,
      role: "assistant",
      origin: "assistant",
      status: "complete",
      text: "Mid v2 reply: mist drifts across the empty flagstones.",
      response: { model: "mock-model", provider: "mock", inputTokens: 210, outputTokens: 60 },
    });

    await sql`
      UPDATE threads
      SET active_leaf_turn_id = ${midV2ReplyId}::uuid
      WHERE id = ${branchedThread.id}::uuid
    `;
  } finally {
    await sql.end({ timeout: 2 });
  }

  // 4. Fork from rootV2ReplyId (on the active branch of a source that has branches).
  const forkId = randomUUID();
  const forked = await session.request(
    "POST",
    apiThreadForkPath(branchedThread.id),
    { id: forkId, originTurnId: rootV2ReplyId },
    { decode: jsonResponse(threadSchema) },
  );
  const forkSend = await sendMessage(session, progress, {
    threadId: forked.id,
    text: "Fork local: describe the lantern inscription.",
    mock: { text: "Fork local reply: bronze runes glow faintly on the lantern." },
    timeoutMs: 60_000,
    full: false,
  });
  finishResult(progress, forkSend);

  const terminal = terminalResult(
    "seed",
    { outcome: "complete", reason: null },
    {
      scenario: "branched-chat",
      projectId,
      threadId: branchedThread.id,
      linearThreadId: linearThread.id,
      forkThreadId: forked.id,
      turns: {
        rootV1UserId,
        rootV1ReplyId,
        rootV2UserId,
        rootV2ReplyId,
        compactionId,
        midV1UserId,
        failedAttemptId,
        midV1ReplyId,
        midV2UserId,
        midV2ReplyId,
      },
    },
  );

  ctx.out.result(terminal.result, (value) =>
    [
      `scenario ${value.scenario}`,
      `project ${value.projectId}`,
      `branched thread ${value.threadId}`,
      `linear thread ${value.linearThreadId}`,
      `fork thread ${value.forkThreadId}`,
      `active leaf (mid v2): ${value.turns.midV2ReplyId}`,
      `mid v1 leaf (with forgotten failure): ${value.turns.midV1ReplyId}`,
      `root v1 leaf: ${value.turns.rootV1ReplyId}`,
    ].join("\n"),
  );
  return terminal.exitCode;
}
