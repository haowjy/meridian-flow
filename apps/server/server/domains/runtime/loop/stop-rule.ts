import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

export type WriterRow = {
  id: string;
  seq: number;
  delivered: boolean;
  byExecution: boolean;
  handedBackBy: string | null;
  hasSiblings: boolean;
};

export type StopFacts = {
  execution: { id: string; holder: "assistant" | "compaction" | null } | null;
  liveLease: { executionId: string; holder: "assistant" | "compaction" | null } | null;
  receipt: readonly string[];
  rows: readonly WriterRow[];
  continuesWriterAnswer: boolean;
};

export type HandBackScopeFacts =
  | { kind: "ids"; ids: readonly string[] }
  | { kind: "seen"; seenThrough: number; mine: readonly string[] };

export type HandBackReadScope = HandBackScopeFacts | { kind: "all_pending" };

export type StopPress = {
  seenThrough: number;
  seenExecutionId: string | null;
  mine: readonly string[];
};

export type HandBackDecision = {
  handBack: string[];
  suspend: string[];
  answered: string[];
  gone: string[];
};

export type StopDecision = HandBackDecision & {
  cancelExecutionId: string | null;
};

function covered(rows: readonly WriterRow[], scope: HandBackScopeFacts): WriterRow[] {
  const picked =
    scope.kind === "ids"
      ? new Set(scope.ids)
      : new Set([
          ...rows.filter((row) => row.seq <= scope.seenThrough).map((row) => row.id),
          ...scope.mine,
        ]);
  return rows.filter((row) => picked.has(row.id)).sort((left, right) => left.seq - right.seq);
}

function takesOn(facts: StopFacts, row: WriterRow): boolean {
  return facts.receipt.includes(row.id) || row.byExecution;
}

type RowOutcome = "gone" | "hand_back" | "suspend" | "answered";

function classifyRow(
  row: WriterRow,
  receipt: readonly string[],
  cancelsCompaction: boolean,
  suspendBranchVersions: boolean,
): RowOutcome {
  if (row.handedBackBy !== null) return "gone";
  if (!row.delivered && (!receipt.includes(row.id) || cancelsCompaction)) {
    if (row.hasSiblings) return suspendBranchVersions ? "suspend" : "answered";
    return "hand_back";
  }
  return "answered";
}

export function decideHandBack(
  facts: StopFacts,
  scope: HandBackScopeFacts,
  cancels: boolean,
  options?: { suspendBranchVersions?: boolean },
): HandBackDecision {
  const decision: HandBackDecision = { handBack: [], suspend: [], answered: [], gone: [] };
  const cancelsCompaction = cancels && facts.execution?.holder === "compaction";
  const suspendBranchVersions = options?.suspendBranchVersions ?? false;
  for (const row of covered(facts.rows, scope)) {
    const outcome = classifyRow(row, facts.receipt, cancelsCompaction, suspendBranchVersions);
    if (outcome === "gone") decision.gone.push(row.id);
    else if (outcome === "hand_back") decision.handBack.push(row.id);
    else if (outcome === "suspend") decision.suspend.push(row.id);
    else decision.answered.push(row.id);
  }
  return decision;
}

export function decideDeparture(facts: StopFacts): {
  handBack: string[];
  suspend: string[];
  cancelExecutionId: string | null;
} {
  const { liveLease } = facts;
  const cancelsCompaction = liveLease !== null && liveLease.holder === "compaction";
  const handBack: string[] = [];
  const suspend: string[] = [];
  for (const row of [...facts.rows].sort((left, right) => left.seq - right.seq)) {
    const outcome = classifyRow(row, facts.receipt, cancelsCompaction, true);
    if (outcome === "hand_back") handBack.push(row.id);
    else if (outcome === "suspend") suspend.push(row.id);
  }
  return {
    handBack,
    suspend,
    cancelExecutionId: liveLease?.executionId ?? null,
  };
}

export function decideStop(facts: StopFacts, press: StopPress): StopDecision {
  const scope: HandBackScopeFacts = {
    kind: "seen",
    seenThrough: press.seenThrough,
    mine: press.mine,
  };
  const inP = new Set(covered(facts.rows, scope).map((row) => row.id));
  const execution = facts.execution;
  const pressRows = facts.rows.filter((row) => inP.has(row.id));
  const laterRows = facts.rows.filter((row) => !inP.has(row.id));
  const cancels =
    execution !== null &&
    (execution.id === press.seenExecutionId ||
      facts.continuesWriterAnswer ||
      pressRows.some((row) => takesOn(facts, row))) &&
    !laterRows.some((row) => takesOn(facts, row));
  return {
    ...decideHandBack(facts, scope, cancels, { suspendBranchVersions: true }),
    cancelExecutionId: cancels ? execution.id : null,
  };
}

export type SendNowPress = {
  seenThrough: number;
  seenExecutionId: string;
  waiting: readonly string[];
};

export function decideSendNow(
  facts: StopFacts,
  press: SendNowPress,
): { cancelExecutionId: string | null } {
  const waiting = new Set(press.waiting);
  const execution = facts.execution;
  const cancels =
    execution !== null &&
    execution.id === press.seenExecutionId &&
    !facts.rows.some(
      (row) => (waiting.has(row.id) || row.seq > press.seenThrough) && takesOn(facts, row),
    );
  return { cancelExecutionId: cancels ? execution.id : null };
}

export function handBackFingerprint(
  body:
    | {
        kind: "hand_back" | "stop";
        scope: HandBackScopeFacts;
        seenExecutionId?: string | null;
      }
    | {
        kind: "branch";
        targetTurnId: string;
      }
    | {
        kind: "edit_departure";
        targetTurnId: string;
      },
): string {
  if (body.kind === "branch" || body.kind === "edit_departure") {
    return bytesToHex(
      sha256(utf8ToBytes(JSON.stringify({ kind: body.kind, targetTurnId: body.targetTurnId }))),
    );
  }
  const scope =
    body.scope.kind === "ids"
      ? { kind: "ids", ids: [...body.scope.ids].sort() }
      : {
          kind: "seen",
          seenThrough: body.scope.seenThrough,
          mine: [...body.scope.mine].sort(),
        };
  return bytesToHex(
    sha256(
      utf8ToBytes(
        JSON.stringify({ kind: body.kind, scope, seenExecutionId: body.seenExecutionId ?? null }),
      ),
    ),
  );
}
