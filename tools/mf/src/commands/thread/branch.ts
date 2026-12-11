import type { FailureOccurrence } from "@meridian/contracts/failures";
import {
  apiThreadSnapshotPath,
  branchThreadRequestSchema,
  type ThreadSnapshotResponse,
  threadSnapshotSchema,
} from "@meridian/contracts/protocol";
import {
  type BranchSwitchCommand,
  type BranchSwitchOutcome,
  createBranchSwitchOperation,
  nextOccurrence,
} from "@meridian/thread-client";
import { CliError, usageError } from "../../core/cli-error";
import {
  type CommandSpec,
  flag,
  readJsonArg,
  requirePositional,
  stringOption,
} from "../../core/command";
import { jsonResponse } from "../../core/session";
import { ambiguousError, printFrozenRequest, refusedError, sessionHttp } from "./hand-back-adapter";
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
    let held: BranchSwitchCommand | null = null;
    let targetTurnId: string | null = null;
    if (replay !== undefined) {
      const parsed = branchThreadRequestSchema.safeParse(readJsonArg(replay, "--replay"));
      if (!parsed.success) throw usageError("--replay is not a printed Branch request");
      held = {
        requestId: parsed.data.requestId,
        targetTurnId: parsed.data.targetTurnId,
        occurrence: nextOccurrence(0, crypto.randomUUID()),
      };
    } else {
      const rawTarget = requirePositional(ctx, 1, "<targetTurnId>");
      const snapshot = await session.request("GET", apiThreadSnapshotPath(threadId), undefined, {
        decode: jsonResponse(threadSnapshotSchema),
      });
      targetTurnId = resolveTargetTurnId(snapshot, rawTarget);
    }

    const bodyOf = (command: BranchSwitchCommand) => ({
      requestId: command.requestId,
      targetTurnId: command.targetTurnId,
    });
    let failure: FailureOccurrence | undefined;
    const operation = createBranchSwitchOperation({
      threadId,
      ports: {
        failureLog: {
          record(record) {
            if (record.phase === "recorded")
              failure = { occurrenceId: record.occurrenceId, failure: record.failure };
          },
        },
        http: sessionHttp(session),
        applySnapshot: () => {},
        store: {
          pending: () => (held ? [held] : []),
          record(command) {
            held = command;
            printFrozenRequest(ctx.out, "branch", bodyOf(command), replayCommand);
            return true;
          },
          accept: () => true,
          drop: () => true,
        },
      },
    });

    let outcome: BranchSwitchOutcome | undefined;
    if (held) {
      printFrozenRequest(ctx.out, "branch", bodyOf(held), replayCommand);
      outcome = (await operation.resume())[0];
    } else if (targetTurnId) {
      outcome = await operation.switchTo(targetTurnId);
    }
    if (!outcome) throw new CliError("protocol", "branch produced no outcome");
    if (outcome.kind === "refused") throw refusedError("branch", outcome.status, failure);
    if (outcome.kind === "ambiguous")
      throw ambiguousError("branch", threadId, outcome.request, replayCommand, failure);
    if (outcome.kind !== "confirmed")
      throw new CliError("protocol", `branch could not be recorded (${outcome.kind})`);

    const full = flag(ctx, "full");
    const activeLeafTurnId = outcome.snapshot.turns.at(-1)?.id ?? null;
    const terminal = terminalResult(
      "thread.branch",
      { outcome: "complete", reason: null },
      {
        threadId,
        targetTurnId: outcome.command.targetTurnId,
        activeLeafTurnId,
        turnCount: outcome.snapshot.turns.length,
        handedBack: outcome.handedBack.map((message) =>
          full ? message : { userTurnId: message.userTurnId },
        ),
        next: [`./mf thread view ${threadId}`],
      },
    );
    ctx.out.result(terminal.result, (value) => {
      const summary = `switched to ${value.targetTurnId} (leaf ${value.activeLeafTurnId ?? "none"}, ${value.turnCount} turns, handed back ${value.handedBack.length})`;
      return full ? handedBackText(summary, outcome.handedBack) : summary;
    });
    return terminal.exitCode;
  },
};
