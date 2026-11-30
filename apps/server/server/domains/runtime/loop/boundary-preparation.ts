import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Block, OrchestratorEvent, Thread, Turn } from "@meridian/contracts/threads";
import { nextTurnPosition } from "../../threads/index.js";
import {
  type ActivatedSkillBody,
  formatInvokedSkills,
  isSkillBodyTurn,
  SKILL_BODY_METADATA,
} from "./activated-skills.js";
import { loadUserSkillBody } from "./available-skills.js";
import { contentForBlockInput, localBlockFromEvent } from "./block-helpers.js";
import { type CreditedBlocks, frontierLookup } from "./frontier-recording.js";
import { createLocalTurn } from "./local-turn.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { loadReferenceReads, type ReferenceEvidence } from "./reference-context.js";
import { lazyThreadModel } from "./turn-context-assembly.js";

export async function prepareReferenceReads(input: {
  deps: OrchestratorDeps;
  thread: Thread;
  threadId: ThreadId;
  userTurnId: string;
  assistantTurnId: string;
  blocks: readonly Block[];
  credited: CreditedBlocks;
  signal?: AbortSignal;
}): Promise<{ blocks: Block[]; events: OrchestratorEvent[]; evidence: ReferenceEvidence }> {
  const { blocks: loaded, evidence } = await loadReferenceReads({
    blocks: input.blocks,
    userTurnId: input.userTurnId,
    threadId: input.threadId,
    assistantTurnId: input.assistantTurnId,
    reader: input.deps.referenceReader,
    model: lazyThreadModel({
      thread: input.thread,
      agentRevisions: input.deps.agentRevisions,
      agentCatalog: input.deps.agentCatalog,
      gateway: input.deps.gateway,
    }),
    signal: input.signal,
    recordingFrontier: frontierLookup(
      input.deps,
      () => [...input.credited.ids(), ...input.blocks.map((block) => block.id)],
      { threadId: input.threadId, turnId: input.assistantTurnId },
    ),
  });
  if (loaded.length === 0) return { blocks: [...input.blocks], events: [], evidence };
  const events = loaded.map((block) => ({
    type: "block.upserted" as const,
    block: contentForBlockInput({
      id: block.id,
      turnId: block.turnId,
      responseId: block.responseId,
      blockType: block.blockType,
      sequence: block.sequence,
      content: block.content,
      status: "complete",
    }),
  }));
  const updatedById = new Map(loaded.map((block) => [block.id, block]));
  return {
    blocks: input.blocks.map((block) => updatedById.get(block.id) ?? block),
    events,
    evidence,
  };
}

type SkillBodyPreparation =
  | { kind: "none" }
  | { kind: "existing"; turn: Turn }
  | { kind: "created"; turn: Turn; block: Block };

export async function prepareSkillBodies(input: {
  deps: OrchestratorDeps;
  threadId: ThreadId;
  invokingTurnId: TurnId;
  existingTurns: readonly Turn[];
  slugs: readonly string[];
  loadSkillBodies: (slugs: readonly string[]) => Promise<ActivatedSkillBody[]>;
}): Promise<SkillBodyPreparation> {
  if (input.slugs.length === 0) return { kind: "none" };
  const existing = input.existingTurns.find(
    (turn) => turn.prevTurnId === input.invokingTurnId && isSkillBodyTurn(turn),
  );
  if (existing) return { kind: "existing", turn: existing };
  const invokingTurn = input.existingTurns.find((turn) => turn.id === input.invokingTurnId);
  if (!invokingTurn) throw new Error(`Skill invocation turn not found: ${input.invokingTurnId}`);
  const skills = await input.loadSkillBodies(input.slugs);
  const artifacts = createSkillBodyArtifacts(
    input.threadId,
    input.invokingTurnId,
    nextTurnPosition(invokingTurn),
    skills,
  );
  return { kind: "created", turn: artifacts.turn, block: localBlockFromEvent(artifacts.block) };
}

export function createSkillBodyPreparation(slugs: readonly string[]) {
  let pending = slugs;
  let stagedTurnId: TurnId | undefined;
  return {
    async prepare(input: {
      deps: OrchestratorDeps;
      thread: Thread;
      threadId: ThreadId;
      invokingTurnId: TurnId | null;
      invokingTurnPosition: number | null;
    }) {
      if (pending.length === 0) return null;
      if (!input.invokingTurnId || input.invokingTurnPosition === null)
        throw new Error("Activated skill body has no invoking turn");
      const skills = await Promise.all(
        pending.map((slug) =>
          loadUserSkillBody({
            thread: input.thread,
            slug,
            agentRevisions: input.deps.agentRevisions,
            agentCatalog: input.deps.agentCatalog,
          }),
        ),
      );
      const body = createSkillBodyArtifacts(
        input.threadId,
        input.invokingTurnId,
        nextTurnPosition({ position: input.invokingTurnPosition }),
        skills,
      );
      stagedTurnId = body.turn.id;
      return body;
    },
    committed(turns: readonly Turn[]) {
      if (turns.some((turn) => turn.id === stagedTurnId)) pending = [];
    },
  };
}

function createSkillBodyArtifacts(
  threadId: ThreadId,
  invokingTurnId: TurnId,
  position: number,
  skills: readonly ActivatedSkillBody[],
) {
  const turn = createLocalTurn({
    threadId,
    position,
    prevTurnId: invokingTurnId,
    role: "system",
    origin: "system",
    status: "complete",
    metadata: SKILL_BODY_METADATA,
  });
  const block = contentForBlockInput({
    id: turn.id,
    turnId: turn.id,
    blockType: "text",
    sequence: 0,
    textContent: formatInvokedSkills(skills),
    status: "complete",
  });
  return { turn, block };
}
