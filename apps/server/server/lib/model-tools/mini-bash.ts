import type { DocumentId, UserId } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { BashResult } from "@meridian/contracts/threads";
import type { InstructionTarget } from "../../domains/context/index.js";
import { isFileAccessDenied } from "../../domains/file-policy/index.js";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import { documentTarget, threadContainerTarget } from "../file-targets.js";
import {
  type Base,
  flush,
  landedBashInstructionTargets,
  mergedEvidence,
  shownInCall,
} from "./bash-flush.js";
import { evaluateBashPolicy } from "./bash-policy.js";
import { createWriteHandler, resolveDocumentAddress } from "./document-tools.js";
import { documentGrant } from "./file-access.js";
import type { FlowEntry, FlowTree, FlowWriteDenial } from "./mini-bash-fs.js";
import { readDocument } from "./read-document.js";
import { runSandboxBash } from "./sandbox-bash.js";
import { areaOfPath } from "./shown-paths.js";
import {
  isToolError,
  resolveToolCall,
  type ToolCall,
  type ToolWiringDeps,
  toolError,
} from "./tool-context.js";

type BashToolInput = {
  command: string;
  timeoutMs?: number;
  background?: boolean;
  monitor?: boolean;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const MINI_BASH_MAX_TIMEOUT_MS = 30_000;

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
    samePlace: async (from, to) => {
      const source = areaOfPath(from);
      const destination = areaOfPath(to);
      return (
        source?.area === destination?.area &&
        (call.execution.draftId === null || source?.draftable === destination?.draftable)
      );
    },
  };
}

export function createBashHandler(deps: ToolWiringDeps) {
  return async (input: unknown, ctx: ToolHandlerContext) => {
    const { command, timeoutMs, background, monitor } = input as BashToolInput;
    const call = await resolveToolCall(deps, "bash", ctx);
    if (isToolError(call)) return call;
    const binding = await deps.agentRevisions.readThreadBinding(ctx.threadId);
    const policy = binding?.configuration["bash-policy"];
    if (policy?.deny.length) {
      const refusal = evaluateBashPolicy(command, policy);
      if (refusal) return toolError(refusal);
    }
    const writerId = call.context.resolution.thread.userId as UserId;
    if (
      deps.sandboxHost &&
      deps.sandboxTaskManager &&
      deps.isSubscribed &&
      (await deps.isSubscribed(writerId))
    ) {
      return runSandboxBash(deps, call, ctx, {
        command,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(background !== undefined ? { background } : {}),
        ...(monitor !== undefined ? { monitor } : {}),
      });
    }
    const bases = new Map<string, Base>();
    const { run, plan, reads } = await deps.bashRunner.run(
      flowTree(deps, call, ctx, bases),
      command,
      {
        signal: ctx.signal,
        timeoutMs: Math.min(timeoutMs ?? DEFAULT_TIMEOUT_MS, MINI_BASH_MAX_TIMEOUT_MS),
      },
    );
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
    const instructionTargets: InstructionTarget[] = landedBashInstructionTargets(landed);
    const writtenUris = new Set(instructionTargets.map((target) => target.uri));
    if (run.exitCode === 0 && reads) {
      const spaceReads = reads.filter((read) => {
        if (writtenUris.has(read.uri)) return false;
        const parsed = parseToolAddress(read.uri);
        return parsed !== null && (parsed.mount.kind === "space" || parsed.mount.kind === "mount");
      });
      if (spaceReads.length === 1) {
        const only = spaceReads[0];
        if (only) {
          instructionTargets.push({
            ...(only.documentId ? { documentId: only.documentId as DocumentId } : {}),
            uri: only.uri,
            marksSelfShown: true,
          });
        }
      }
    }
    return {
      output,
      ...(evidence ? { evidence } : {}),
      ...(instructionTargets.length > 0 ? { instructionTargets } : {}),
    };
  };
}
