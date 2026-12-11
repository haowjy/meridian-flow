import {
  apiThreadSnapshotPath,
  branchThreadRequestSchema,
  type ThreadSnapshotResponse,
  threadSnapshotSchema,
} from "@meridian/contracts/protocol";
import { CliError, usageError } from "../../core/cli-error";
import {
  type CommandSpec,
  flag,
  readJsonArg,
  requirePositional,
  stringOption,
} from "../../core/command";
import { jsonResponse } from "../../core/session";
import { runHandBack } from "./hand-back-adapter";
import { handedBackText } from "./queue-output";
import { resolveThreadId, THREAD_TARGET_OPTIONS } from "./resolve";
import { terminalResult } from "./result";

function resolveTargetTurnId(snapshot: ThreadSnapshotResponse, raw: string): string {
  const candidates = new Set<string>();
  for (const turn of snapshot.turns) {
    candidates.add(turn.id);
    for (const siblingId of turn.siblingIds) candidates.add(siblingId);
  }
  if (candidates.has(raw)) return raw;
  const matches = [...candidates].filter((id) => id.startsWith(raw));
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length > 1) {
    throw new CliError("usage", `Turn prefix "${raw}" is ambiguous`, {
      details: { matches },
    });
  }
  return raw;
}

export const threadBranchCommand: CommandSpec = {
  path: ["thread", "branch"],
  summary: "Switch the chat to the branch containing a target turn version",
  args: "<thread> <targetTurnId>",
  route: "POST /api/threads/:threadId/branch",
  options: {
    ...THREAD_TARGET_OPTIONS,
    full: { type: "boolean", description: "Include handed-back messages' blocks" },
    replay: {
      type: "string",
      description:
        "Post exactly this printed Branch request (JSON, @file, or -) without resolving from a new snapshot",
    },
  },
  examples: [
    "./mf thread branch c3 3f9a1c",
    "./mf thread branch c3 3f9a1c --json",
    "./mf thread branch c3 --replay @branch-request.json",
  ],
  async run(ctx) {
    const session = await ctx.session();
    const threadId = await resolveThreadId(
      session,
      requirePositional(ctx, 0, "<thread>"),
      stringOption(ctx, "project"),
    );
    const replay = stringOption(ctx, "replay");
    const replayCommand = `./mf thread branch ${threadId}`;
    let input: Parameters<typeof runHandBack>[0]["input"];
    if (replay !== undefined) {
      const parsed = branchThreadRequestSchema.safeParse(readJsonArg(replay, "--replay"));
      if (!parsed.success) throw usageError("--replay is not a printed Branch request");
      input = {
        replay: {
          kind: "branch",
          requestId: parsed.data.requestId,
          targetTurnId: parsed.data.targetTurnId,
        },
      };
    } else {
      const rawTarget = requirePositional(ctx, 1, "<targetTurnId>");
      const snapshot = await session.request("GET", apiThreadSnapshotPath(threadId), undefined, {
        decode: jsonResponse(threadSnapshotSchema),
      });
      input = { press: { kind: "branch", targetTurnId: resolveTargetTurnId(snapshot, rawTarget) } };
    }

    const outcome = await runHandBack({
      out: ctx.out,
      session,
      threadId,
      label: "branch",
      replayCommand,
      input,
    });
    if (outcome.command.kind !== "branch" || !outcome.snapshot) {
      throw new CliError("protocol", "branch response missing snapshot");
    }

    const full = flag(ctx, "full");
    const activeLeafTurnId = outcome.snapshot.turns.at(-1)?.id ?? null;
    const handedBack = outcome.result.handedBack;
    const terminal = terminalResult(
      "thread.branch",
      { outcome: "complete", reason: null },
      {
        threadId,
        targetTurnId: outcome.command.targetTurnId,
        activeLeafTurnId,
        turnCount: outcome.snapshot.turns.length,
        handedBack: handedBack.map((message) =>
          full ? message : { userTurnId: message.userTurnId },
        ),
        next: [`./mf thread view ${threadId}`],
      },
    );
    ctx.out.result(terminal.result, (value) => {
      const summary = `switched to ${value.targetTurnId} (leaf ${value.activeLeafTurnId ?? "none"}, ${value.turnCount} turns, handed back ${value.handedBack.length})`;
      return full ? handedBackText(summary, handedBack) : summary;
    });
    return terminal.exitCode;
  },
};
