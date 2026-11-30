import { modelResult, parseEditHandle } from "@meridian/agent-edit/integration";
import type { DraftId, ThreadId, TurnId } from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { TreeReceipt } from "../../domains/collab/contracts.js";
import { contextPortForThread } from "../../domains/context/index.js";
import {
  folderHolds,
  reachPath,
  runTreeUndo,
} from "../../domains/context/tree-commands/tree-commands.js";
import { runWithEditGrants } from "../../domains/file-policy/index.js";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import { threadContainerTarget } from "../file-targets.js";
import { fileAccessDeniedError, firstRefusal } from "./file-access.js";
import { areaOfPath, namesEvidence, shownNamesOf } from "./shown-paths.js";
import {
  contextErrorMessage,
  operationFailed,
  type ToolCall,
  type ToolWiringDeps,
  writeToolError,
} from "./tool-context.js";

type InverseInput = {
  command: "undo" | "revert";
  path: string;
  edit?: string;
  count?: number;
};

export type TreeInverse =
  | { kind: "answer"; answer: Awaited<ReturnType<typeof reverseReceipt>> }
  | {
      kind: "then_text";
      count: number;
      undone: string[];
      answer: Awaited<ReturnType<typeof reverseReceipt>>;
    };

type TreeHistory = ReturnType<ToolWiringDeps["documentSync"]["treeHistory"]>;

type Chosen = { receipts: TreeReceipt[]; text: number };

function choose(
  input: InverseInput,
  history: Awaited<ReturnType<TreeHistory["historyOf"]>>,
): Chosen | { available: number; requested: number } | null {
  const count = input.command === "revert" ? 1 : (input.count ?? 1);
  if (input.command === "revert") {
    const handle = input.edit === undefined ? undefined : parseEditHandle(input.edit);
    const picked = history.all.find((receipt) => receipt.wId === handle && receipt.kind !== "undo");
    return picked ? { receipts: [picked], text: 0 } : null;
  }
  const units = undoUnits(history);
  const taken = units.slice(0, count);
  const receipts = taken.flatMap((unit) => unit.receipts);
  if (receipts.length === 0) return null;
  if (taken.length < count) return { available: taken.length, requested: count };
  return { receipts, text: taken.reduce((sum, unit) => sum + unit.text, 0) };
}

function undoUnits(history: Awaited<ReturnType<TreeHistory["historyOf"]>>): Chosen[] {
  const steps = [
    ...history.undo.map((receipt) => ({
      at: receipt.wId,
      receipt,
      command: receipt.commandId,
    })),
    ...history.text.undo.map((at) => ({
      at,
      receipt: null,
      command: history.text.commands[at] ?? null,
    })),
  ].sort((a, b) => b.at - a.at);
  const units: Chosen[] = [];
  const byCommand = new Map<string, Chosen>();
  for (const step of steps) {
    let unit = step.command ? byCommand.get(step.command) : undefined;
    if (!unit) {
      unit = { receipts: [], text: 0 };
      units.push(unit);
      if (step.command) byCommand.set(step.command, unit);
    }
    if (step.receipt) unit.receipts.push(step.receipt);
    else unit.text += 1;
  }
  return units;
}

export async function runTreeInverse(
  deps: ToolWiringDeps,
  call: ToolCall,
  input: InverseInput,
  ctx: ToolHandlerContext,
): Promise<TreeInverse | null> {
  const parts = areaOfPath(input.path);
  if (!parts) return null;
  const shown = await shownNamesOf(ctx);
  const threadId = ctx.threadId as ThreadId;
  const read = await call.context.port.readTree(parts.area, {
    read: (scope) => ({
      reached: reachPath(scope, parts.area, shown, parts.rest, { deleted: true }),
      holds: folderHolds(scope, shown),
    }),
  });
  const treeHistory = deps.documentSync.treeHistory();
  let node: { id: string; kind: string } | undefined;
  if (read.ok && read.value.reached.kind === "node") node = read.value.reached.node;
  else if (read.ok) {
    const left = await treeHistory.nodeLeftAt(
      threadId,
      `${parts.area}${parts.rest}`,
      read.value.holds,
    );
    if (left) node = { id: left.node, kind: left.folder ? "folder" : "document" };
  }
  if (!node) return null;
  const history = await treeHistory.historyOf(threadId, node.id, node.kind !== "folder");
  const chosen = choose(input, history);
  if (chosen === null) return null;
  if ("available" in chosen)
    return {
      kind: "answer",
      answer: writeToolError(
        input.command,
        `Only ${chosen.available} ${chosen.available === 1 ? "edit" : "edits"} to undo in ${input.path}; requested ${chosen.requested}. Nothing was changed.`,
      ),
    };

  const done: Array<Awaited<ReturnType<typeof reverseReceipt>>> = [];
  for (const receipt of chosen.receipts) {
    const answer = await reverseReceipt(deps, call, input, ctx, receipt, node.id);
    done.push(answer);
    if ("isError" in answer && answer.isError) break;
  }
  const last = done.at(-1) as (typeof done)[number];
  if (chosen.text === 0 || ("isError" in last && last.isError))
    return { kind: "answer", answer: last };
  return {
    kind: "then_text",
    count: chosen.text,
    undone: chosen.receipts.map((receipt) => `e${receipt.wId}`),
    answer: last,
  };
}

async function reverseReceipt(
  deps: ToolWiringDeps,
  call: ToolCall,
  input: InverseInput,
  ctx: ToolHandlerContext,
  receipt: TreeReceipt,
  nodeId: string,
) {
  const parts = areaOfPath(input.path) as NonNullable<ReturnType<typeof areaOfPath>>;
  const history = deps.documentSync.treeHistory();
  const threadId = ctx.threadId as ThreadId;
  const target = await threadContainerTarget(call.context.resolution, input.path);
  const grant = target ? await deps.fileAccess.authorize(call.principal, target, "edit") : null;
  if (grant && "denied" in grant) return fileAccessDeniedError(input.command, grant, input.path);
  const drafted = receipt.draftId !== null;
  const port = drafted
    ? call.context.port
    : contextPortForThread(deps.contextPorts, call.context.resolution, {
        destination: { kind: "live" },
      });
  let handle: string | undefined;
  const kind = "undo";
  const places = { area: parts.area, roots: new Map<string, string>(), locate: () => null };

  const run = await runWithEditGrants(deps.fileAccess, grant ? [grant] : [], () =>
    port.treeCommand(parts.area, {
      origin: {
        type: "agent",
        agentSlug: ctx.agentSlug,
        threadId: ctx.threadId,
        turnId: ctx.turnId,
      },
      drafted,
      checkClosedOwners: true,
      make: (scope, judge) => {
        places.roots.set(parts.area, scope.root);
        return {
          result: runTreeUndo(scope, places, receipt.records, nodeId, input.path, judge),
        };
      },
      afterWrite: async (result, scope) => {
        if (result.made.length === 0 && result.fate !== "taken") return;
        const recorded = await history.recordAgentTreeChange({
          subject: receipt.subject,
          nodes: result.touched.map((touched) => ({
            nodeId: touched.node,
            beforeAt: touched.before,
            afterAt: touched.after,
          })),
          records: result.made,
          op: receipt.op,
          threadId,
          ...(ctx.turnId ? { turnId: ctx.turnId as TurnId } : {}),
          ...(ctx.responseIdentity ? { responseIdentity: ctx.responseIdentity } : {}),
          ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
          ...(scope.view.draft && !result.inLive ? { draftId: scope.view.draft as DraftId } : {}),
          shownAt: `${parts.area}${parts.rest}`,
          reverses: { kind, receipt: receipt.id },
        });
        handle = recorded.handle;
      },
    }),
  );
  if (!run.ok) return fileAccessDeniedError(input.command, firstRefusal(run.refusal), input.path);
  if (!run.value.ok)
    return writeToolError(input.command, contextErrorMessage(input.command, run.value.error));
  const done = run.value.value;
  const undone = done.fate === "acts" || done.fate === "taken";
  const status = !undone
    ? done.fate === "closed"
      ? "returned"
      : done.fate === "purged"
        ? "purged"
        : "cant_undo_changed"
    : done.partial
      ? "partial"
      : "reversed";
  const payload = {
    path: done.landedAt,
    ...(handle ? { write: { id: handle } } : {}),
    ...(done.kept ? { tree: { kept: done.kept } } : {}),
    ...(!undone
      ? {
          message:
            done.fate === "closed"
              ? closedUndoMessage(input.command, done.closed?.why)
              : operationFailed(input.command, status),
        }
      : {}),
  };
  return {
    output: modelResult({ command: input.command, status, payload }),
    metadata: { treeWrite: true },
    evidence: { shown: [], ...namesEvidence(done.delta) },
  };
}

function closedUndoMessage(command: "undo" | "revert", why: ClosedOwnerWhy | undefined): string {
  switch (why) {
    case "chat_frozen":
      return "The change stayed because undo would write into a chat in Trash. Restore the chat before undoing the change.";
    case "work_deleted":
      return "The change stayed because undo would write into a deleted Work. Restore the Work before undoing the change.";
    case "work_archived":
      return "The change stayed because undo would write into an archived Work. Unarchive the Work before undoing the change.";
    default:
      return operationFailed(command, "closed_owner");
  }
}
