import type { HandoffBriefProps } from "@meridian/contracts/components";
import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { Turn } from "@meridian/contracts/threads";
import {
  continuesFromLine,
  type HandoffFailureOutcome,
  HandoffFailureOutcomeCodec,
  HandoffSeedMetadataCodec,
} from "../../threads/index.js";
import { contentForBlockInput } from "../loop/block-helpers.js";
import type { PersistenceDeps } from "../loop/persistence.js";
import { persistAndAppendEvents } from "../loop/persistence.js";
import type { SummaryOutcome } from "../ports/conversation-summarizer.js";

export function handoffSeedBlock(
  seed: Turn,
  brief?: { text: string; model: string },
  historyReadable = false,
) {
  const metadata = HandoffSeedMetadataCodec.parse(seed.metadata);
  const sourceRef = metadata.sourceRef;
  const history = historyReadable
    ? `${brief ? "\n" : " "}Read ${brief ? "the full conversation" : "it"} with thread_history(${JSON.stringify({ ref: sourceRef })}).`
    : "";
  const continues = continuesFromLine(sourceRef);
  const modelText = brief
    ? `<prior-session-context source="${sourceRef}">\n${brief.text}\n</prior-session-context>\n${continues}${history}`
    : `This conversation was handed off from ${sourceRef} with no brief. ${continues}${history}`;
  const props: HandoffBriefProps = {
    state: brief ? "available" : "unavailable",
    brief: brief?.text ?? null,
    sourceThreadId: metadata.sourceThreadId,
    sourceRef,
    sourceTitle: metadata.sourceTitle,
    cutoffTurnId: metadata.cutoffTurnId,
    model: brief?.model ?? null,
    modelText,
  };
  return contentForBlockInput({
    turnId: seed.id,
    blockType: "custom",
    sequence: 0,
    status: "complete",
    content: { kind: "handoff-brief", props },
  });
}

type HandoffSeedOutcome = {
  summarizer?: SummaryOutcome["summarizer"];
  failure?: HandoffFailureOutcome;
  cause?: string;
};

export async function completeHandoffSeed(
  deps: PersistenceDeps,
  completed: Turn,
  block: ReturnType<typeof handoffSeedBlock>,
  outcome: HandoffSeedOutcome,
): Promise<Turn> {
  const saved = await deps.repos.turns.findById(completed.id);
  if (!saved) throw new Error("Handoff seed disappeared");
  if (saved.status !== "pending") return saved;
  const metadata = await recordHandoffSeedOutcome(deps, saved, outcome);
  completed = { ...completed, metadata: metadata.metadata };
  await persistAndAppendEvents(deps, completed.threadId, async () => ({
    result: undefined,
    events: [
      { type: "block.upserted", block },
      completed.status === "complete"
        ? { type: "turn.completed", turn: completed }
        : completed.status === "cancelled"
          ? { type: "turn.cancelled", turn: completed }
          : {
              type: "turn.error",
              turn: completed,
              error: {
                ...meridianErrorFromSystem(
                  outcome.failure?.reason === "credits_exhausted"
                    ? "credits_exhausted"
                    : "handoff_brief_failed",
                  completed.error ?? "",
                ),
                details: {
                  ...HandoffFailureOutcomeCodec.parse(completed.metadata),
                  ...(outcome.cause ? { cause: outcome.cause } : {}),
                },
              },
            },
    ],
  }));
  return completed;
}

export async function recordHandoffSeedOutcome(
  deps: Pick<PersistenceDeps, "repos">,
  turn: Turn,
  outcome: HandoffSeedOutcome,
): Promise<Turn> {
  if (turn.status !== "pending") return turn;
  const metadata = {
    ...HandoffSeedMetadataCodec.parse(turn.metadata),
    ...(outcome.summarizer ? { summarizer: outcome.summarizer } : {}),
    ...(outcome.failure ?? {}),
  };
  await deps.repos.turns.updateStatus(turn.id, { status: turn.status, metadata });
  return { ...turn, metadata };
}
