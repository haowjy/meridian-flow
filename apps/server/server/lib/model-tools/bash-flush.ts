import {
  type AgentEditResultV1,
  createReplyMutations,
  type DocumentToolCommand,
  documentObservation,
  type LinkShowing,
  type ObservationFrontier,
} from "@meridian/agent-edit/integration";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts";
import type { ModelEditKey } from "@meridian/contracts/drafts";
import type { DocumentRevisionEvidence } from "@meridian/contracts/protocol";
import type { BashFileChange, JsonValue } from "@meridian/contracts/threads";
import type { InstructionTarget } from "../../domains/context/index.js";
import {
  addDelta,
  decodeDelta,
  emptyShown,
} from "../../domains/context/tree-commands/names-shown.js";
import type { ResultEvidence, ToolHandlerContext } from "../../domains/runtime/index.js";
import { linkViewKey, type ShownLink } from "../../shared/model-evidence.js";
import type { createWriteHandler } from "./document-tools.js";
import type { FlowPlan } from "./mini-bash-fs.js";
import { evidenceOf } from "./shown-link-capture.js";
import { namesEvidence } from "./shown-paths.js";
import type { ToolCall } from "./tool-context.js";

export type WriteHandler = ReturnType<typeof createWriteHandler>;

/** What one read inside the call showed: the base its writes plan against, and its evidence. */
export type Base = { frontier?: ObservationFrontier; showing?: LinkShowing };

export type Landed = {
  change: BashFileChange;
  /** Original pre-settled path (e.g. sandbox disk relPath before Space URI normalization strips `.md`). */
  sourcePath?: string;
  documentId?: DocumentId;
  evidence?: ResultEvidence;
};

export function landedBashInstructionTargets(
  items: readonly Pick<Landed, "change" | "documentId">[],
): InstructionTarget[] {
  const targets: InstructionTarget[] = [];
  for (const { change, documentId } of items) {
    if (change.failed) continue;
    if (change.change === "created" || change.change === "edited") {
      targets.push({
        ...(documentId ? { documentId } : {}),
        uri: change.path,
        marksSelfShown: true,
      });
    } else if (change.change === "moved" || change.change === "copied") {
      targets.push({
        ...(documentId ? { documentId } : {}),
        uri: change.path,
        marksSelfShown: false,
      });
    }
  }
  return targets;
}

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

export interface FlushExtras {
  preFailed?: readonly BashFileChange[];
  binaryWrites?: readonly (() => Promise<BashFileChange>)[];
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
      command: { command: "create", path, content: text } as DocumentToolCommand,
      change: { change: documentId ? "edited" : "created", path } satisfies BashFileChange,
    })),
  ];
  const deletes = plan.deletes.map(deleteCommand);
  if (preFailed.length + commands.length + binaryWrites.length + deletes.length === 0) return [];

  const landed: Landed[] = preFailed.map((change) => ({ change }));

  const needsDocumentWrite = commands.length + deletes.length > 0;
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
  async function runDocumentCommand(
    command: DocumentToolCommand,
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
    let documentId: DocumentId | undefined;
    const outcome = await write(command, {
      ...ctx,
      ...(frontiers ? { frontiers } : {}),
      modelEdit: {
        key,
        render(raw) {
          const answer = raw as {
            isError?: boolean;
            output?: unknown;
            metadata?: { documentRevisions?: readonly DocumentRevisionEvidence[] };
            evidence?: ResultEvidence;
          };
          evidence = answer.evidence;
          const revId = answer.metadata?.documentRevisions?.[0]?.documentId;
          if (revId) documentId = revId as DocumentId;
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
      ...(evidence ? { evidence } : {}),
    };
  }

  for (const { command, change } of commands) {
    landed.push(await runDocumentCommand(command, change));
  }

  for (const runBinary of binaryWrites) {
    landed.push({ change: await runBinary() });
  }

  const hadEarlierFailure = landed.some((item) => item.change.failed);
  for (const { command, change } of deletes) {
    if (hadEarlierFailure) {
      landed.push({ change: { ...change, failed: "not deleted, as an earlier change failed" } });
      continue;
    }
    landed.push(await runDocumentCommand(command, change));
  }

  return landed;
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
