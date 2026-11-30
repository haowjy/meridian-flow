import type { DraftId, ThreadId, TurnId } from "@meridian/contracts";
import { joinContextUri, modelAddress } from "@meridian/contracts/context-uri";
import { canonicalLeaf, entryExtension, storedFilename } from "@meridian/contracts/protocol";
import { descendantsOf, listRecords, segmentOf } from "@meridian/project-tree";
import type { TreeScope } from "../../domains/context/ports/context-adapter.js";
import type { ContextPort, PreparedContextCopy } from "../../domains/context/ports/context-port.js";
import type { ShownDelta } from "../../domains/context/tree-commands/names-shown.js";
import { movesInto, reachPath } from "../../domains/context/tree-commands/tree-commands.js";
import type { FileDestination } from "../../domains/file-policy/index.js";
import { agentDraftOwner } from "../../domains/file-policy/index.js";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import { refusalMessage } from "./refusal-copy.js";
import { areaOfPath, printedNames, shownNamesOf } from "./shown-paths.js";
import { type ToolCall, type ToolWiringDeps, writeToolError } from "./tool-context.js";

const folderPart = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

export type CopiedAcross = {
  copied: number;
  landed: Array<{ from: string; to: string }>;
  notCopied: string[];
  handle?: string;
  names: ShownDelta | undefined;
};

export async function prepareCopies(
  call: ToolCall,
  ctx: ToolHandlerContext,
  command: { from: readonly string[]; path: string; many: boolean },
  destination?: FileDestination,
): Promise<{ refused: unknown } | PreparedCopies> {
  const to = areaOfPath(command.path) as NonNullable<ReturnType<typeof areaOfPath>>;
  const shown = await shownNamesOf(ctx);
  const notCopied: string[] = [];
  const sources: Array<{ from: string; uri: string; kind: "file" | "folder"; nodeId: string }> = [];
  for (const from of command.from) {
    const source = areaOfPath(from) as NonNullable<ReturnType<typeof areaOfPath>>;
    const found = await call.context.port.readTree(source.area, {
      read: (scope) => reachPath(scope, source.area, shown, source.rest),
    });
    const reached = found.ok ? found.value : undefined;
    if (reached?.kind !== "node") {
      const unavailable = refusalMessage({
        kind: "copy_source_unavailable",
        path: from,
        inTrash: reached?.kind === "gone" && reached.why === "deleted",
      });
      if (!command.many)
        return {
          refused: writeToolError(
            "move",
            refusalMessage({ kind: "nothing_copied", source: unavailable }),
          ),
        };
      notCopied.push(unavailable);
      continue;
    }
    const folder = reached.node.kind === "folder";
    sources.push({
      from,
      uri: reached.uri,
      kind: folder ? "folder" : "file",
      nodeId: reached.node.id,
    });
  }
  if (sources.length === 0) return { area: to.area, sources, notCopied };

  const intoFolder =
    command.many ||
    (await (async () => {
      const named = await call.context.port.readTree(to.area, {
        read: (scope) => reachPath(scope, to.area, shown, to.rest, { destination: true }),
      });
      const isFolder =
        named.ok && named.value.kind === "node" && named.value.node.kind === "folder";
      return movesInto(command.path, sources[0]?.kind === "folder", () => isFolder);
    })());
  const at = to.rest.replace(/\/+$/, "");
  const into = intoFolder ? to.rest : folderPart(at);
  const done = await call.context.port.prepareCopy({
    sources: sources.map((source) => ({
      uri: source.uri,
      expected: { kind: source.kind, nodeId: source.nodeId },
      ...(destination?.kind === "draft"
        ? { view: { kind: "draft" as const, draft: destination.draftId } }
        : {}),
    })),
    destinationUri: joinContextUri(to.area, into),
    ...(destination?.kind === "draft"
      ? {
          destinationDraft: {
            owner: agentDraftOwner(call.principal).owner,
            draftId: destination.draftId,
            threadId: ctx.threadId as ThreadId,
            userId: call.principal.accountId,
          },
        }
      : {}),
  });
  if (!done.ok)
    return {
      refused: writeToolError("move", refusalMessage({ kind: "context", error: done.error })),
    };
  const name = intoFolder ? "" : at.slice(into.length);
  return { area: to.area, sources, notCopied, name, copy: done.value };
}

type PreparedCopies = {
  area: string;
  sources: Array<{ from: string; nodeId: string }>;
  notCopied: string[];
  name?: string;
  copy?: PreparedContextCopy;
};

export async function recordCopies(
  deps: ToolWiringDeps,
  call: ToolCall,
  ctx: ToolHandlerContext,
  port: ContextPort,
  { area, sources, notCopied, name, copy }: PreparedCopies,
  drafted: boolean,
): Promise<CopiedAcross | { refused: unknown }> {
  if (!copy) return { copied: 0, landed: [], notCopied, names: undefined };
  const done = await copy.write();
  if (!done.ok)
    return {
      refused: writeToolError("move", refusalMessage({ kind: "context", error: done.error })),
    };
  const { entries, folders } = done.value;
  const roots = sources.flatMap((source) => {
    const entry = entries.find((entry) => entry.copiedFrom === source.nodeId);
    return entry ? [{ source, entry }] : [];
  });
  if (!roots.length) return { copied: 0, landed: [], notCopied, names: undefined };
  const made = await port.treeCommand(area, {
    drafted,
    make: (scope) => {
      const creates = new Map(
        listRecords(scope.writer.doc).flatMap((record) =>
          record.type === "create" ? [[record.node, record.id] as const] : [],
        ),
      );
      const recordsOf = (nodes: readonly string[]) =>
        nodes.flatMap((node) => {
          const record = creates.get(node);
          return record ? [{ record, node }] : [];
        });
      const before = scope.writer.view(scope.view);
      const records = recordsOf(folders);
      const names = roots.map(({ entry }) => {
        records.push(...recordsOf([entry.id, ...descendantsOf(before, entry.id)]));
        const renamed = name ? renameCopy(scope, entry.id, name) : undefined;
        if (renamed) records.push({ record: renamed, node: entry.id });
        const shown = scope.writer.view(scope.view).nodes.get(entry.id);
        return shown && segmentOf(shown);
      });
      return { result: { records, names, draftId: scope.view.draft } };
    },
  });
  if (!made.ok) throw new Error(`The copy's tree did not write: ${made.error.code}`);

  const landed = roots.map(({ source, entry }, at) => {
    const copiedAt = entry.path.replace(/^\/+|\/+$/g, "");
    const named = made.value.names[at];
    const path = named ? `${folderPart(copiedAt)}${named}` : copiedAt;
    return {
      from: source.from,
      to: joinContextUri(area, `${path}${entry.kind === "folder" ? "/" : ""}`),
      node: entry.id,
    };
  });
  const first = landed[0];
  const recorded = first
    ? await deps.documentSync.treeHistory().recordAgentTreeChange({
        subject: first.node,
        nodes: landed.map(({ node, from, to }) => ({
          nodeId: node,
          beforeAt: null,
          afterAt: to,
          copiedFrom: from,
        })),
        records: made.value.records,
        op: "create",
        ...(made.value.draftId ? { draftId: made.value.draftId as DraftId } : {}),
        threadId: ctx.threadId as ThreadId,
        ...(ctx.turnId ? { turnId: ctx.turnId as TurnId } : {}),
        ...(ctx.responseIdentity ? { responseIdentity: ctx.responseIdentity } : {}),
        ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
        shownAt: first.to,
      })
    : undefined;
  return {
    copied: roots.length,
    landed: landed.map(({ from, to }) => ({ from, to })),
    notCopied,
    ...(recorded ? { handle: recorded.handle } : {}),
    names: await printedNames(
      call,
      area,
      roots.map(({ entry }) => entry.id),
    ),
  };
}

function renameCopy(scope: TreeScope, node: string, name: string): string | undefined {
  const copied = scope.writer.view(scope.view).nodes.get(node);
  if (!copied) return undefined;
  if (copied.kind === "folder") {
    if (name === copied.name) return undefined;
    return scope.writer.rename(scope.view, scope.actor, node, name).id;
  }
  if (canonicalLeaf(name) === canonicalLeaf(copied.name)) return undefined;
  const parsed = storedFilename(name, {
    extension: entryExtension(copied),
    editable: copied.kind === "document",
    filetype: copied.filetype,
  });
  if (!parsed.ok) return undefined;
  const filetype = parsed.filename.filetype;
  return scope.writer.rename(
    scope.view,
    scope.actor,
    node,
    parsed.name,
    filetype && filetype !== copied.filetype ? filetype : undefined,
  ).id;
}
