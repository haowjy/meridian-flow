import { randomUUID } from "node:crypto";
import {
  apiThreadSnapshotPath,
  type Turn,
  threadSnapshotSchema,
} from "@meridian/contracts/protocol";
import {
  buildMessageDoc,
  postCompactEdit,
  postEditMessage,
  serializeMessageDoc,
} from "@meridian/thread-client";
import { CliError } from "../../core/cli-error";
import {
  type CommandSpec,
  readValueArg,
  requirePositional,
  stringOption,
} from "../../core/command";
import { jsonResponse } from "../../core/session";
import { ambiguousError, refusedError, sessionHttp } from "./hand-back-adapter";
import { resolveThreadId, THREAD_TARGET_OPTIONS } from "./resolve";
import { terminalResult } from "./result";

function resolveTurn(turns: readonly Turn[], raw: string): Turn {
  const exact = turns.find((turn) => turn.id === raw);
  if (exact) return exact;
  const matches = turns.filter((turn) => turn.id.startsWith(raw));
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length > 1) {
    throw new CliError("usage", `Turn prefix "${raw}" is ambiguous`, {
      details: { matches: matches.map((turn) => turn.id) },
    });
  }
  throw new CliError("not_found", `Turn "${raw}" was not found on the active branch`);
}

export const threadEditCommand: CommandSpec = {
  path: ["thread", "edit"],
  summary: "Edit a writer message or compaction turn, creating a new branch version",
  args: "<thread> <turnId> <message>",
  route: "POST /api/threads/:threadId/messages | /controls",
  options: {
    ...THREAD_TARGET_OPTIONS,
  },
  examples: [
    './mf thread edit c3 3f9a1c "Rewrite the pier scene from Mara\'s POV."',
    './mf thread edit c3 <compactionTurnId> "Keep all dialogue verbatim."',
  ],
  async run(ctx) {
    const session = await ctx.session();
    const threadId = await resolveThreadId(
      session,
      requirePositional(ctx, 0, "<thread>"),
      stringOption(ctx, "project"),
    );
    const turnRef = requirePositional(ctx, 1, "<turnId>");
    const rawMessage = readValueArg(requirePositional(ctx, 2, "<message>"));
    const snapshot = await session.request("GET", apiThreadSnapshotPath(threadId), undefined, {
      decode: jsonResponse(threadSnapshotSchema),
    });
    const target = resolveTurn(snapshot.turns, turnRef);
    const http = sessionHttp(session);
    const replayCommand = `./mf thread edit ${threadId} ${target.id}`;

    if (target.role === "compaction") {
      const id = randomUUID();
      const instructions = rawMessage.trim();
      const outcome = await postCompactEdit({ http }, threadId, {
        id,
        editOfTurnId: target.id,
        ...(instructions ? { instructions } : {}),
      });
      if (outcome.kind === "refused") throw refusedError("edit", outcome.status);
      if (outcome.kind === "ambiguous")
        throw ambiguousError("edit", threadId, outcome.request, replayCommand);
      const handedBack = outcome.response.handedBack ?? [];
      const terminal = terminalResult(
        "thread.edit",
        { outcome: "complete", reason: null },
        {
          threadId,
          kind: "compaction",
          editOfTurnId: target.id,
          controlId: outcome.response.id,
          turnId: outcome.response.turnId,
          handedBack: handedBack.map((message) => ({ userTurnId: message.userTurnId })),
          next: [`./mf thread tail ${threadId} --until-idle`],
        },
      );
      ctx.out.result(
        terminal.result,
        (value) =>
          `edited compaction ${value.editOfTurnId} -> control ${value.controlId}${value.turnId ? ` (turn ${value.turnId})` : ""}${value.handedBack.length ? `, handed back ${value.handedBack.length}` : ""}`,
      );
      return terminal.exitCode;
    }

    const message = serializeMessageDoc(buildMessageDoc({ text: rawMessage }));
    const submissionId = randomUUID();
    const outcome = await postEditMessage({ http }, threadId, {
      submissionId,
      editOfTurnId: target.id,
      blocks: message.blocks,
      references: [...message.references],
      activatedSkillSlugs: [...message.activatedSkillSlugs],
    });
    if (outcome.kind === "refused") throw refusedError("edit", outcome.status);
    if (outcome.kind === "ambiguous")
      throw ambiguousError("edit", threadId, outcome.request, replayCommand);

    const handedBack = outcome.response.handedBack ?? [];
    const terminal = terminalResult(
      "thread.edit",
      { outcome: "complete", reason: null },
      {
        threadId,
        kind: "message",
        editOfTurnId: target.id,
        submissionId,
        userTurnId: outcome.response.userTurnId,
        handedBack: handedBack.map((message) => ({ userTurnId: message.userTurnId })),
        next: [`./mf thread tail ${threadId} --until-idle`],
      },
    );
    ctx.out.result(
      terminal.result,
      (value) =>
        `edited turn ${value.editOfTurnId} -> new version ${value.userTurnId}${value.handedBack.length ? `, handed back ${value.handedBack.length}` : ""}`,
    );
    return terminal.exitCode;
  },
};
