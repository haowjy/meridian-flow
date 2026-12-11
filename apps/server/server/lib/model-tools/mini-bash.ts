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
import type { BashFileChange, BashResult, JsonValue } from "@meridian/contracts/threads";
import {
  addDelta,
  decodeDelta,
  emptyShown,
} from "../../domains/context/tree-commands/names-shown.js";
import { isFileAccessDenied } from "../../domains/file-policy/index.js";
import type { ResultEvidence, ToolHandlerContext } from "../../domains/runtime/index.js";
import { linkViewKey, type ShownLink } from "../../shared/model-evidence.js";
import { documentTarget, threadContainerTarget } from "../file-targets.js";
import { createWriteHandler, resolveDocumentAddress } from "./document-tools.js";
import { documentGrant } from "./file-access.js";
import type { FlowEntry, FlowPlan, FlowTree, FlowWriteDenial } from "./mini-bash-fs.js";
import { readDocument } from "./read-document.js";
import { evidenceOf } from "./shown-link-capture.js";
import { areaOfPath, namesEvidence } from "./shown-paths.js";
import {
  isToolError,
  resolveToolCall,
  type ToolCall,
  type ToolWiringDeps,
  toolError,
} from "./tool-context.js";

type BashToolInput = { command: string; timeoutMs?: number };

type WriteHandler = ReturnType<typeof createWriteHandler>;

const DEFAULT_TIMEOUT_MS = 15_000;
/** What one read inside the call showed: the base its writes plan against, and its evidence. */
type Base = { frontier?: ObservationFrontier; showing?: LinkShowing };

class BinaryFile extends Error {
  readonly code = "EINVAL";
}

/** Flow's tree for one call: what this agent may list and read, and where it may write. */
function flowTree(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  bases: Map<string, Base>,
): FlowTree {
  const { port, resolution } = call.context;
  const { principal } = call;
  const stats = new Map<string, Promise<FlowEntry | null>>();
  const readable = async (ids: readonly string[]) => {
    const access = await deps.fileAccess.listAccess(principal, ids as DocumentId[]);
    return (id: string) => access.get(id as DocumentId)?.level !== undefined;
  };
  const listAddress = (address: string) => (address === "" ? "/" : address);
  const list = async (address: string) => {
    const listed = await port.list(listAddress(address));
    if (!listed.ok) return null;
    const ids = listed.value.entries.flatMap((entry) =>
      entry.documentId ? [entry.documentId] : [],
    );
    const canRead = await readable(ids);
    const entries = new Map<string, FlowEntry>();
    for (const entry of listed.value.entries) {
      const uri = entry.uri.replace(/\/$/, "");
      const name = uri.slice(uri.lastIndexOf("/") + 1);
      const child: FlowEntry | null =
        entry.kind === "directory"
          ? { kind: "directory" }
          : entry.documentId && canRead(entry.documentId)
            ? {
                kind: "file",
                documentId: entry.documentId,
                text: entry.editable,
                ...(entry.sizeBytes === undefined ? {} : { size: entry.sizeBytes }),
                ...(entry.updatedAt ? { mtime: new Date(entry.updatedAt) } : {}),
              }
            : null;
      if (!child) continue;
      entries.set(name, child);
      const at =
        address === "" || address.endsWith("/") ? `${address}${name}` : `${address}/${name}`;
      if (!stats.has(at)) stats.set(at, Promise.resolve(child));
    }
    return entries;
  };
  const stat = async (address: string): Promise<FlowEntry | null> => {
    const ref = await port.stat(address);
    if (ref.ok) {
      const id = ref.value.documentId;
      if (!id || !(await readable([id]))(id)) return null;
      return {
        kind: "file",
        documentId: id,
        text: ref.value.kind === "tracked",
        ...(ref.value.sizeBytes === undefined ? {} : { size: ref.value.sizeBytes }),
      };
    }
    return (await port.list(listAddress(address))).ok ? { kind: "directory" } : null;
  };
  return {
    list,
    stat(address) {
      let found = stats.get(address);
      if (!found) {
        found = stat(address);
        stats.set(address, found);
      }
      return found;
    },
    async read(address) {
      const resolved = await resolveDocumentAddress(call.context, "read", address);
      if (isToolError(resolved)) {
        if (resolved.output.status === "binary_file")
          throw new BinaryFile(`EINVAL: binary file (use the read tool), open '${address}'`);
        throw Object.assign(new Error(`ENOENT: no such file or directory, open '${address}'`), {
          code: "ENOENT",
        });
      }
      const grant = await documentGrant(deps, principal, "read", resolved, "read");
      if (isToolError(grant))
        throw Object.assign(new Error(`EACCES: permission denied, open '${address}'`), {
          code: "EACCES",
        });
      const outcome = await readDocument(deps, grant, resolved, { hostRead: "text" }, ctx);
      if (outcome.isError || outcome.text === undefined)
        throw Object.assign(
          new Error(`EIO: ${outcome.result.message ?? "read failed"}, open '${address}'`),
          {
            code: "EIO",
          },
        );
      bases.set(resolved.documentId, {
        ...(outcome.frontier ? { frontier: outcome.frontier } : {}),
        ...(outcome.showing ? { showing: outcome.showing } : {}),
      });
      return outcome.text;
    },
    async denial(address, entry): Promise<FlowWriteDenial | null> {
      const target =
        entry?.kind === "file" && entry.documentId
          ? documentTarget(
              entry.documentId,
              principal.agent && { spaceId: principal.agent.projectId, uri: address },
            )
          : await threadContainerTarget(resolution, address);
      if (!target) return "EACCES";
      const grant = await deps.fileAccess.authorize(principal, target, "edit");
      if (!isFileAccessDenied(grant)) return null;
      return grant.reason === "agent_read_only" || grant.reason === "not_found"
        ? "EACCES"
        : "EROFS";
    },
    sameList: async (from, to) => areaOfPath(from)?.area === areaOfPath(to)?.area,
  };
}

/** Links this call's reads showed, as the latest showing until the call's evidence is stored. */
function shownInCall(showing: LinkShowing | undefined): ShownLink[] {
  if (!showing) return [];
  return showing.links.map((link) => ({
    ...link,
    holderUri: showing.holderUri,
    view: linkViewKey(showing.view),
    at: Number.MAX_SAFE_INTEGER,
  }));
}

type Landed = { change: BashFileChange; evidence?: ResultEvidence };

const deleteCommand = (path: string) => ({
  command: { command: "delete", path } as DocumentToolCommand,
  change: { change: "deleted", path } satisfies BashFileChange,
});

/**
 * Hands the plan to the document tools one change at a time, each its own model edit keyed under
 * this call, so every document gets one write with one Undo receipt and partial failure is visible.
 * Deletes come last and are kept when anything before them failed: `cp a b && rm a` must not send
 * `a` to Trash when `b` never saved.
 */
async function flush(
  write: WriteHandler,
  call: ToolCall,
  ctx: ToolHandlerContext,
  plan: FlowPlan,
  bases: ReadonlyMap<string, Base>,
): Promise<Landed[]> {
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
  if (commands.length + deletes.length === 0) return [];
  const responseId = ctx.responseIdentity?.modelResponseId;
  if (!responseId || !ctx.toolCallId) throw new Error("bash writes need the call's model response");
  const thread = call.context.resolution.thread;
  const frontiers: ToolHandlerContext["frontiers"] =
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
  const landed: Landed[] = [];
  for (const [index, { command, change }] of [...commands, ...deletes].entries()) {
    const isDelete = index >= commands.length;
    if (isDelete && landed.slice(0, commands.length).some((item) => item.change.failed)) {
      landed.push({ change: { ...change, failed: "not deleted, as an earlier change failed" } });
      continue;
    }
    const key: ModelEditKey = {
      threadId: thread.id as ModelEditKey["threadId"],
      responseId,
      toolCallId: `${ctx.toolCallId}:${index}`,
      accountId: thread.userId as UserId,
      projectId: thread.projectId as ProjectId,
    };
    let evidence: ResultEvidence | undefined;
    const outcome = await write(command, {
      ...ctx,
      ...(frontiers ? { frontiers } : {}),
      modelEdit: {
        key,
        render(raw) {
          const answer = raw as { isError?: boolean; output?: unknown; evidence?: ResultEvidence };
          evidence = answer.evidence;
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
    landed.push({ change: settled(change, outcome), ...(evidence ? { evidence } : {}) });
  }
  return landed;
}

function settled(change: BashFileChange, outcome: unknown): BashFileChange {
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
    ...(result.path ? { path: result.path } : {}),
    ...(result.write?.id ? { edit: result.write.id } : {}),
    ...(result.destination ? { destination: result.destination } : {}),
  };
}

/** The call's evidence: every document it read, then every write, so a write's frontier wins. */
function mergedEvidence(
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

export function createBashHandler(deps: ToolWiringDeps) {
  return async (input: unknown, ctx: ToolHandlerContext) => {
    const { command, timeoutMs = DEFAULT_TIMEOUT_MS } = input as BashToolInput;
    const call = await resolveToolCall(deps, "bash", ctx);
    if (isToolError(call)) return call;
    const bases = new Map<string, Base>();
    const { run, plan } = await deps.bashRunner.run(flowTree(deps, call, ctx, bases), command, {
      signal: ctx.signal,
      timeoutMs,
    });
    if (ctx.signal.aborted) return toolError({ message: "bash was stopped." });
    const write = createWriteHandler({
      ...deps,
      shownLinks: {
        forDocument: async (threadId, documentId) => [
          ...(await deps.shownLinks.forDocument(threadId, documentId)),
          ...shownInCall(bases.get(documentId)?.showing),
        ],
      },
    });
    const landed = await flush(write, call, ctx, plan, bases);
    const output: BashResult = { ...run, files: landed.map((item) => item.change) };
    const evidence = mergedEvidence(landed, bases);
    return { output, ...(evidence ? { evidence } : {}) };
  };
}
