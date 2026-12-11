import type { Block, Turn } from "@meridian/contracts/protocol";
import { compareSeq } from "@meridian/contracts/protocol";
import type { AiWriteMode } from "@meridian/contracts/works";
import { isOptimisticTurnId } from "../view/optimistic-turn-id";
import { sameBlock } from "./same-turn";
import { baseTurnFields } from "./state-helpers";

export type EnsureAssistantTurnOptions = {
  createdAt?: string;
  prevTurnId?: string | null;
  writeMode?: Turn["writeMode"];
};

export type TurnStatusPatch = Partial<
  Pick<
    Turn,
    | "completedAt"
    | "usage"
    | "error"
    | "finishReason"
    | "inputTokens"
    | "outputTokens"
    | "reasoningTokens"
    | "cacheReadTokens"
    | "cacheWriteTokens"
    | "totalCostUsd"
    | "totalMillicredits"
    | "responseCount"
  >
>;

export function createAssistantTurn(
  threadId: string,
  turnId: string,
  createdAt: string,
  existingTurns: readonly Turn[],
  opts?: EnsureAssistantTurnOptions,
): Turn {
  const previousTurn = existingTurns.at(-1);
  const prevTurnId =
    opts && "prevTurnId" in opts ? (opts.prevTurnId ?? null) : (previousTurn?.id ?? null);
  return {
    id: turnId,
    threadId,
    position: 0,
    prevTurnId,
    role: "assistant",
    origin: "assistant",
    writeMode: opts?.writeMode ?? null,
    status: "streaming",
    promptBakeId: null,
    finishReason: null,
    ...baseTurnFields(),
    error: null,
    createdAt: opts?.createdAt ?? createdAt,
    completedAt: null,
    blocks: [],
    executionId: null,
    reservedForUserTurnIds: [],
    delivery: null,
    forgottenBy: null,
    siblingIds: [],
    responses: [],
  };
}

export type EnsureAssistantTurnResult =
  | { kind: "rejected" }
  | { kind: "existing"; turns: Turn[] }
  | { kind: "created"; turns: Turn[]; turn: Turn };

export function ensureAssistantTurnIn(
  existing: Turn[],
  threadId: string,
  turnId: string,
  createdAt: string,
  opts?: EnsureAssistantTurnOptions,
): EnsureAssistantTurnResult {
  const existingTurn = existing.find((turn) => turn.id === turnId);
  if (existingTurn) {
    if (existingTurn.role !== "assistant") return { kind: "rejected" };
    const turns =
      opts?.writeMode !== undefined && existingTurn.writeMode !== opts.writeMode
        ? existing.map((turn) =>
            turn.id === turnId ? { ...turn, writeMode: opts.writeMode ?? null } : turn,
          )
        : existing;
    return { kind: "existing", turns };
  }
  const turn = createAssistantTurn(threadId, turnId, createdAt, existing, opts);
  return { kind: "created", turns: [...existing, turn], turn };
}

export type SwitchTurnFacts = {
  turnId: string;
  controlId: string;
  mode: AiWriteMode;
  prevTurnId: string | null;
  position: number;
};

export type HeldDividers = ReadonlyMap<string, { turn: Turn; seq: string }>;

function placedAfterAnchor(turns: readonly Turn[], turn: Turn): Turn[] | null {
  if (turn.prevTurnId === null) return [turn, ...turns];
  const at = turns.findIndex((candidate) => candidate.id === turn.prevTurnId);
  if (at < 0) return null;
  return [...turns.slice(0, at + 1), turn, ...turns.slice(at + 1)];
}

export function ensureDividerTurnIn(
  state: { turns: Turn[]; dividers: HeldDividers },
  turn: Turn,
  seq: string,
): { turns: Turn[]; dividers: HeldDividers } {
  const { turns: existing } = state;
  if (existing.some((candidate) => candidate.id === turn.id)) return state;
  const held = state.dividers.get(turn.id);
  if (held) {
    const turns = placedAfterAnchor(existing, held.turn);
    return turns ? { turns, dividers: state.dividers } : state;
  }
  return {
    turns: placedAfterAnchor(existing, turn) ?? existing,
    dividers: new Map(state.dividers).set(turn.id, { turn, seq }),
  };
}

export function switchDividerTurn(
  threadId: string,
  facts: SwitchTurnFacts,
  createdAt: string,
): Turn {
  return {
    id: facts.turnId,
    threadId,
    position: facts.position,
    prevTurnId: facts.prevTurnId,
    role: "system",
    origin: "system",
    writeMode: facts.mode,
    status: "complete",
    promptBakeId: null,
    finishReason: null,
    ...baseTurnFields(),
    error: null,
    createdAt,
    completedAt: createdAt,
    blocks: [],
    metadata: {
      kind: "write_mode_switch",
      mode: facts.mode,
      controlMessageId: facts.controlId,
    },
    executionId: null,
    reservedForUserTurnIds: [],
    delivery: null,
    forgottenBy: null,
    siblingIds: [],
    responses: [],
  };
}

export type AwaitingDivider = { turnId: string; seq: string };

export function dividersAwaitingAnchorIn(state: {
  turns: readonly Turn[];
  dividers: HeldDividers;
}): AwaitingDivider[] {
  const present = new Set(state.turns.map((turn) => turn.id));
  const waiting: AwaitingDivider[] = [];
  for (const [turnId, { turn, seq }] of state.dividers) {
    if (present.has(turnId)) continue;
    const anchor = turn.prevTurnId;
    if (typeof anchor === "string" && !present.has(anchor)) waiting.push({ turnId, seq });
  }
  return waiting;
}

export function upsertBlockIn(turns: Turn[], turnId: string, block: Block): Turn[] | null {
  const turnIndex = turns.findIndex((turn) => turn.id === turnId);
  const turn = turns[turnIndex];
  if (!turn) return null;
  const normalized = block.turnId === turnId ? block : { ...block, turnId };
  const current = turn.blocks.find((existing) => existing.sequence === block.sequence);
  if (current && sameBlock(current, normalized)) return null;
  const blocks = [
    ...turn.blocks.filter((existing) => existing.sequence !== block.sequence),
    normalized,
  ].sort((a, b) => a.sequence - b.sequence);
  return turns.map((existing, index) => (index === turnIndex ? { ...existing, blocks } : existing));
}

export function patchTurnStatusIn(
  turns: Turn[],
  turnId: string,
  status: Turn["status"],
  patch: TurnStatusPatch = {},
): Turn[] | null {
  const turnIndex = turns.findIndex((turn) => turn.id === turnId);
  if (turnIndex < 0) return null;
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as TurnStatusPatch;
  return turns.map((turn, index) => (index === turnIndex ? { ...turn, ...defined, status } : turn));
}

export type Tombstones = ReadonlyMap<string, string>;

export type TurnsWithTombstones = { turns: Turn[]; tombstones: Tombstones };

export function removeTurnsIn(
  state: TurnsWithTombstones,
  ids: readonly string[],
  seq: string,
): TurnsWithTombstones {
  const drop = new Set(ids);
  const turns = state.turns.filter((turn) => !drop.has(turn.id));
  let tombstones: Map<string, string> | null = null;
  for (const id of drop) {
    const held = state.tombstones.get(id);
    if (held !== undefined && compareSeq(held, seq) >= 0) continue;
    tombstones ??= new Map(state.tombstones);
    tombstones.set(id, seq);
  }
  if (turns.length === state.turns.length && !tombstones) return state;
  return { turns, tombstones: tombstones ?? state.tombstones };
}

export type ForgottenStamp = { byTurnId: string; seq: string };
export type ForgottenStamps = ReadonlyMap<string, ForgottenStamp>;

export type TurnsWithForgotten = { turns: Turn[]; forgotten: ForgottenStamps };

export function markForgottenIn(
  state: TurnsWithForgotten,
  ids: readonly string[],
  byTurnId: string,
  seq = "0",
): TurnsWithForgotten {
  let forgotten: Map<string, ForgottenStamp> | null = null;
  for (const id of ids) {
    const held = state.forgotten.get(id);
    if (held) {
      if (held.byTurnId === byTurnId && compareSeq(seq, held.seq) > 0) {
        forgotten ??= new Map(state.forgotten);
        forgotten.set(id, { byTurnId, seq });
      }
      continue;
    }
    forgotten ??= new Map(state.forgotten);
    forgotten.set(id, { byTurnId, seq });
  }
  const active = forgotten ?? state.forgotten;
  const turns = state.turns.map((turn) => {
    const stamp = active.get(turn.id);
    return stamp !== undefined && ids.includes(turn.id) && turn.forgottenBy == null
      ? { ...turn, forgottenBy: stamp.byTurnId }
      : turn;
  });
  const changed = turns.some((turn, index) => turn !== state.turns[index]);
  if (!changed && !forgotten) return state;
  return { turns: changed ? turns : state.turns, forgotten: active };
}

export function trimTurnsAfterParent(turns: Turn[], branchParentTurnId: string | null): Turn[] {
  const optimisticAtParent = turns.filter(
    (turn) => isOptimisticTurnId(turn.id) && (turn.prevTurnId ?? null) === branchParentTurnId,
  );
  if (branchParentTurnId === null) {
    return optimisticAtParent.length > 0 ? optimisticAtParent : turns.length === 0 ? turns : [];
  }
  const parentIndex = turns.findIndex((turn) => turn.id === branchParentTurnId);
  if (parentIndex < 0) {
    return optimisticAtParent.length > 0 ? optimisticAtParent : turns.length === 0 ? turns : [];
  }
  const prefix = turns.slice(0, parentIndex + 1);
  if (optimisticAtParent.length === 0) {
    return prefix.length === turns.length ? turns : prefix;
  }
  const prefixIds = new Set(prefix.map((turn) => turn.id));
  const extra = optimisticAtParent.filter((turn) => !prefixIds.has(turn.id));
  return extra.length === 0 && prefix.length === turns.length ? turns : [...prefix, ...extra];
}

export function applySnapshotTo(
  fences: { tombstones: Tombstones; dividers: HeldDividers; forgotten?: ForgottenStamps },
  serverTurns: readonly Turn[],
  nextSeq: string,
): {
  turns: Turn[];
  tombstones: Tombstones;
  dividers: HeldDividers;
  forgotten: ForgottenStamps;
} {
  const { tombstones, dividers, forgotten } = fences;
  const live = new Map([...tombstones].filter(([, seq]) => compareSeq(seq, nextSeq) >= 0));
  const held = new Map([...dividers].filter(([, { seq }]) => compareSeq(seq, nextSeq) >= 0));
  const liveForgotten = forgotten
    ? new Map([...forgotten].filter(([, { seq }]) => compareSeq(seq, nextSeq) >= 0))
    : new Map<string, ForgottenStamp>();
  const stamped = liveForgotten.size
    ? serverTurns.map((turn) =>
        turn.forgottenBy == null && liveForgotten.has(turn.id)
          ? { ...turn, forgottenBy: liveForgotten.get(turn.id)?.byTurnId ?? null }
          : turn,
      )
    : serverTurns;
  const kept = live.size ? stamped.filter((turn) => !live.has(turn.id)) : [...stamped];
  const present = new Set(kept.map((turn) => turn.id));
  let turns = kept;
  for (const [id, { turn }] of held)
    if (!present.has(id)) turns = placedAfterAnchor(turns, turn) ?? turns;
  return {
    turns,
    tombstones: live.size === tombstones.size ? tombstones : live,
    dividers: held.size === dividers.size ? dividers : held,
    forgotten: forgotten && liveForgotten.size === forgotten.size ? forgotten : liveForgotten,
  };
}
