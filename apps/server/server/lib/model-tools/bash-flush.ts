import {
  type AgentEditResultV1,
  createReplyMutations,
  type DocumentToolCommand,
  documentObservation,
  type LinkShowing,
  type ObservationFrontier,
} from "@meridian/agent-edit/integration";
import type { ProjectId, UserId } from "@meridian/contracts";
import type { ModelEditKey } from "@meridian/contracts/drafts";
import { entrySegment, idHex, readSegment } from "@meridian/contracts/protocol";
import type { BashFileChange, JsonValue } from "@meridian/contracts/threads";
import { ROOT, segmentOf, type TreeNode } from "@meridian/project-tree";
import { joinPath } from "../../domains/context/index.js";
import {
  addDelta,
  decodeDelta,
  emptyShown,
} from "../../domains/context/tree-commands/names-shown.js";
import type { ResultEvidence, ToolHandlerContext } from "../../domains/runtime/index.js";
import { linkViewKey, type ShownLink } from "../../shared/model-evidence.js";
import type {
  BinaryWriteCommand,
  createBinaryWriteHandler,
  createWriteHandler,
} from "./document-tools.js";
import type { FlowPlan } from "./mini-bash-fs.js";
import { evidenceOf } from "./shown-link-capture.js";
import { areaOfPath, namesEvidence } from "./shown-paths.js";
import type { ToolCall } from "./tool-context.js";

export type WriteHandler = ReturnType<typeof createWriteHandler>;
export type BinaryWriteHandler = ReturnType<typeof createBinaryWriteHandler>;

/** What one read inside the call showed: the base its writes plan against, and its evidence. */
export type Base = { frontier?: ObservationFrontier; showing?: LinkShowing };

export type Landed = {
  change: BashFileChange;
  /** The path the program wrote, before the write settled where it landed. */
  sourcePath?: string;
  /** Tree node id the change landed on (created, edited, moved, copied, or folder). */
  documentId?: string;
  /** Stored-object URL for a binary write that landed. */
  storageUrl?: string;
  evidence?: ResultEvidence;
};

/** Links this call's reads showed, as the latest showing until the call's evidence is stored. */
export function shownInCall(showing: LinkShowing | undefined): ShownLink[] {
  if (!showing) return [];
  return showing.links.map((link) => ({
    ...link,
    holderUri: showing.holderUri,
    view: linkViewKey(showing.view),
    at: Number.MAX_SAFE_INTEGER,
  }));
}

const deleteCommand = (path: string) => ({
  command: { command: "delete", path } as DocumentToolCommand,
  change: { change: "deleted", path } satisfies BashFileChange,
});

export interface FlushBinaryWrite {
  command: BinaryWriteCommand;
  change: BashFileChange;
}

export interface FlushExtras {
  preFailed?: readonly BashFileChange[];
  binaryWrite?: BinaryWriteHandler;
  binaryWrites?: readonly FlushBinaryWrite[];
}

/**
 * Hands the plan to the document tools one change at a time, each its own model edit keyed under
 * this call, so every document gets one write with one Undo receipt and partial failure is visible.
 * Deletes come last and are kept when anything before them failed (including binary uploads or
 * pre-flush validation errors): `cp a b && rm a` must not send `a` to Trash when `b` never saved.
 */
export async function flush(
  write: WriteHandler,
  call: ToolCall,
  ctx: ToolHandlerContext,
  plan: FlowPlan,
  bases: ReadonlyMap<string, Base>,
  extras?: FlushExtras,
): Promise<Landed[]> {
  const preFailed = extras?.preFailed ?? [];
  const binaryWrites = extras?.binaryWrites ?? [];
  const commands: { command: DocumentToolCommand; change: BashFileChange }[] = [
    ...plan.steps.map((step) =>
      step.op === "mkdir"
        ? {
            command: { command: "create", path: step.path } as DocumentToolCommand,
            change: { change: "folder", path: step.path } satisfies BashFileChange,
          }
        : step.op === "mv"
          ? {
              command: {
                command: "move",
                path: step.to,
                from: { path: step.from },
              } as DocumentToolCommand,
              change: { change: "moved", path: step.to, from: step.from } satisfies BashFileChange,
            }
          : deleteCommand(step.path),
    ),
    ...plan.writes.map(({ path, text, documentId }) => ({
      command: {
        command: "create",
        // A file the call already knows is written to its node by id, whatever its name says.
        path: documentId ? pinnedTo(path, documentId) : path,
        content: text,
      } as DocumentToolCommand,
      change: { change: documentId ? "edited" : "created", path } satisfies BashFileChange,
    })),
  ];
  const deletes = plan.deletes.map(deleteCommand);
  if (preFailed.length + commands.length + binaryWrites.length + deletes.length === 0) return [];

  const landed: Landed[] = preFailed.map((change) => ({ change }));

  const needsDocumentWrite = commands.length + binaryWrites.length + deletes.length > 0;
  let responseId: string | undefined;
  let frontiers: ToolHandlerContext["frontiers"];
  const thread = call.context.resolution.thread;
  if (needsDocumentWrite) {
    responseId = ctx.responseIdentity?.modelResponseId;
    if (!responseId || !ctx.toolCallId) {
      throw new Error("bash writes need the call's model response");
    }
    frontiers =
      ctx.frontiers || bases.size > 0
        ? {
            recording: ctx.frontiers?.recording ?? (async () => null),
            recordingMany: ctx.frontiers?.recordingMany ?? (async () => new Map()),
            planning: async (documentId: string) => {
              const base = bases.get(documentId)?.frontier;
              return base
                ? documentObservation([base])
                : (ctx.frontiers?.planning(documentId) ?? null);
            },
            planningShown: ctx.frontiers?.planningShown ?? (async () => []),
            reply: ctx.frontiers?.reply ?? createReplyMutations(),
          }
        : undefined;
  }

  let writeIndex = 0;
  async function runWrite(
    run: (editCtx: ToolHandlerContext) => Promise<unknown>,
    change: BashFileChange,
  ): Promise<Landed> {
    const index = writeIndex++;
    const key: ModelEditKey = {
      threadId: thread.id as ModelEditKey["threadId"],
      responseId: responseId as string,
      toolCallId: `${ctx.toolCallId}:${index}`,
      accountId: thread.userId as UserId,
      projectId: thread.projectId as ProjectId,
    };
    let evidence: ResultEvidence | undefined;
    let documentId: string | undefined;
    let storageUrl: string | undefined;
    const outcome = await run({
      ...ctx,
      ...(frontiers ? { frontiers } : {}),
      modelEdit: {
        key,
        render(raw) {
          const answer = raw as {
            isError?: boolean;
            output?: unknown;
            evidence?: ResultEvidence;
            metadata?: {
              documentRevisions?: { documentId?: string }[];
              nodeId?: string;
              storageUrl?: string;
            };
          };
          evidence = answer.evidence;
          documentId =
            answer.metadata?.documentRevisions?.[0]?.documentId ?? answer.metadata?.nodeId;
          storageUrl = answer.metadata?.storageUrl;
          return {
            toolResult: {
              toolCallId: key.toolCallId,
              content: [],
              result: JSON.parse(JSON.stringify(answer.output ?? null)) as JsonValue,
              ...(answer.isError ? { isError: true } : {}),
            },
          };
        },
      },
    });
    return {
      change: settled(change, outcome),
      sourcePath: change.path,
      ...(documentId ? { documentId } : {}),
      ...(storageUrl ? { storageUrl } : {}),
      ...(evidence ? { evidence } : {}),
    };
  }

  for (const { command, change } of commands) {
    landed.push(await runWrite((editCtx) => write(command, editCtx), change));
  }

  const binaryWrite = extras?.binaryWrite;
  for (const { command, change } of binaryWrites) {
    if (!binaryWrite) throw new Error("binaryWrites require extras.binaryWrite");
    landed.push(await runWrite((editCtx) => binaryWrite(command, call, editCtx), change));
  }

  const hadEarlierFailure = landed.some((item) => item.change.failed);
  for (const { command, change } of deletes) {
    if (hadEarlierFailure) {
      landed.push({ change: { ...change, failed: "not deleted, as an earlier change failed" } });
      continue;
    }
    landed.push(await runWrite((editCtx) => write(command, editCtx), change));
  }

  await settleFinalPaths(call, landed);
  return landed;
}

/**
 * Re-reads every landed node's path from the tree after the flush finishes, so one source decides
 * every receipt path (files and folders, single changes and batches) and a step that briefly
 * collided with a not-yet-moved sibling (such as a swap) reports where it ended up rather than its
 * momentary `~id` twin name.
 */
async function settleFinalPaths(call: ToolCall, landed: Landed[]): Promise<void> {
  const lastMoveIndex = new Map<string, number>();
  landed.forEach((item, index) => {
    if (!item.change.failed && item.change.change === "moved" && item.documentId) {
      lastMoveIndex.set(item.documentId, index);
    }
  });
  type Group = { area: string; version?: "draft" | "live"; items: Landed[] };
  const groups = new Map<string, Group>();
  landed.forEach((item, index) => {
    if (item.change.failed || item.change.change === "deleted" || !item.documentId) return;
    // A node moved again later in the same batch (e.g. mini-bash `mv a t; mv t b`) keeps the earlier hop's path.
    const movedAgain = lastMoveIndex.get(item.documentId);
    if (movedAgain !== undefined && movedAgain > index) return;
    const area = areaOfPath(item.sourcePath ?? item.change.path)?.area;
    if (!area) return;
    const version = item.change.destination;
    const key = `${area}\0${version ?? ""}`;
    const group = groups.get(key) ?? { area, ...(version ? { version } : {}), items: [] };
    group.items.push(item);
    groups.set(key, group);
  });
  for (const { area, version, items } of groups.values()) {
    const ids = [...new Set(items.map((item) => item.documentId as string))];
    const read = await call.context.port.readTree(area, {
      ...(version ? { version } : {}),
      read: (scope) => {
        const projection = scope.writer.view(scope.view);
        const base = area === "." ? "" : area.replace(/\/$/, "");
        const byId = new Map<string, string>();
        for (const id of ids) {
          const node = projection.nodes.get(id);
          if (!node || node.trashed || node.purged) continue;
          const nodes: TreeNode[] = [];
          for (
            let cur: TreeNode | undefined = node;
            cur && cur.id !== scope.root;
            cur = cur.parent === ROOT ? undefined : projection.nodes.get(cur.parent)
          ) {
            nodes.unshift(cur);
          }
          if (nodes.length === 0 || nodes.some((n) => n.trashed || n.purged)) continue;
          const suffix = node.kind === "folder" ? "/" : "";
          byId.set(id, `${joinPath(base, ...nodes.map((n) => segmentOf(n)))}${suffix}`);
        }
        return byId;
      },
    });
    if (!read.ok) continue;
    for (const item of items) {
      const finalPath = read.value.get(item.documentId as string);
      if (finalPath) item.change = { ...item.change, path: finalPath };
    }
  }
}

function pinnedTo(path: string, documentId: string): string {
  const slash = path.lastIndexOf("/");
  const leaf = readSegment(path.slice(slash + 1)).name;
  return `${path.slice(0, slash + 1)}${entrySegment(leaf, idHex(documentId))}`;
}

export function settled(change: BashFileChange, outcome: unknown): BashFileChange {
  const edit = (
    outcome as {
      modelEdit?: {
        status: string;
        result?: { toolResult: { result: unknown; isError?: boolean } };
      };
    }
  ).modelEdit;
  const toolResult = edit?.result?.toolResult;
  const result = toolResult?.result as Partial<AgentEditResultV1> | null | undefined;
  if (!edit || edit.status === "never" || !toolResult) return { ...change, failed: "not saved" };
  if (
    toolResult.isError ||
    !result ||
    (result.status !== "success" && result.status !== "returned")
  )
    return { ...change, failed: result?.message ?? "not saved" };
  return {
    ...change,
    ...(change.change === "moved" && result.tree?.copied?.length ? { change: "copied" } : {}),
    ...(result.path ? { path: result.path } : {}),
    ...(result.write?.id ? { edit: result.write.id } : {}),
    ...(result.destination ? { destination: result.destination } : {}),
  };
}

/** The call's evidence: every document it read, then every write, so a write's frontier wins. */
export function mergedEvidence(
  landed: readonly Landed[],
  bases: ReadonlyMap<string, Base>,
): ResultEvidence | undefined {
  const all = [
    ...[...bases].map(([documentId, base]) => evidenceOf(documentId, base)),
    ...landed.flatMap((item) => (item.evidence ? [item.evidence] : [])),
  ];
  if (all.length === 0) return undefined;
  const names = emptyShown();
  for (const item of all) if (item.names) addDelta(names, decodeDelta(item.names.snapshot));
  return {
    shown: all.flatMap((item) => item.shown),
    documents: all.flatMap((item) => [
      ...(item.frontier ? [item.frontier] : []),
      ...(item.documents ?? []),
    ]),
    ...namesEvidence({
      whole: [...names.whole],
      names: [...names.names].flatMap(([folder, named]) =>
        [...named].map(([name, node]): [string, string, string | null] => [folder, name, node]),
      ),
    }),
  };
}
