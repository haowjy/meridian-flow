import { removerName, splitDocumentFile } from "@meridian/agent-edit/integration";
import { mountMode, parseToolAddress, visibleMountedPath } from "@meridian/contracts/address";
import { readActor } from "@meridian/project-tree";
import { joinPath, sourceRootOf } from "../../domains/context/index.js";
import {
  addDelta,
  decodeDelta,
  emptyShown,
  encodeDelta,
  type NamesShown,
  printedDelta,
  type ShownDelta,
} from "../../domains/context/tree-commands/names-shown.js";
import { reachPath } from "../../domains/context/tree-commands/tree-commands.js";
import { type ToolHandlerContext, TREE_NAMES_ROOM } from "../../domains/runtime/index.js";
import type { ToolCall, ToolWiringDeps } from "./tool-context.js";

export async function shownNamesOf(
  ctx: Pick<ToolHandlerContext, "shownNames">,
): Promise<NamesShown> {
  const shown = emptyShown();
  for (const bytes of (await ctx.shownNames?.()) ?? []) addDelta(shown, decodeDelta(bytes));
  return shown;
}

export function namesEvidence(delta: ShownDelta | undefined) {
  if (!delta || (delta.whole.length === 0 && delta.names.length === 0)) return {};
  return { names: { room: TREE_NAMES_ROOM, snapshot: encodeDelta(delta) } };
}

export async function printedNames(
  call: ToolCall,
  area: string,
  ids: readonly string[],
  version?: "draft" | "live",
): Promise<ShownDelta | undefined> {
  if (ids.length === 0) return undefined;
  const read = await call.context.port.readTree(area, {
    ...(version ? { version } : {}),
    read: (scope) => printedDelta(scope.list, scope.writer.view(scope.view), ids),
  });
  return read.ok ? read.value : undefined;
}

export function areaOfPath(path: string) {
  const parsed = parseToolAddress(path);
  if (!parsed) return null;
  const { path: rest } = parsed;
  const trailingSlash = rest && path.trimEnd().endsWith("/") ? "/" : "";
  return {
    area: sourceRootOf(parsed),
    draftable: mountMode(parsed) === "draftable",
    rest: rest + trailingSlash,
    uri: parsed.normalized + trailingSlash,
  };
}

export type Reached = {
  path: string;
  delta?: ShownDelta;
  node?: { id: string; kind: "folder" | "document" | "file"; entries: number };
  kept?: string;
  gone?: string;
};

export async function reachShown(
  deps: Pick<ToolWiringDeps, "documentRemovals">,
  call: ToolCall,
  ctx: Pick<ToolHandlerContext, "shownNames" | "threadId">,
  path: string,
  options: {
    version?: "draft" | "live";
    folderOf?: boolean;
    deleted?: boolean;
    /** A program's path: stored names only. */
    exact?: boolean;
  } = {},
): Promise<Reached> {
  const { filePath, fragment } = splitDocumentFile(path);
  const parts = areaOfPath(filePath);
  if (!parts) return { path };
  const shown = await shownNamesOf(ctx);
  const slash = parts.rest.lastIndexOf("/");
  const looked = options.folderOf ? parts.rest.slice(0, slash + 1) : parts.rest;
  const leaf = options.folderOf ? parts.rest.slice(slash + 1) : "";
  if (looked === "") return { path };
  const reached = await call.context.port.readTree(parts.area, {
    ...(options.version ? { version: options.version } : {}),
    read: (scope) =>
      reachPath(scope, parts.area, shown, looked, {
        destination: options.folderOf === true,
        ...(options.deleted ? { deleted: true } : {}),
        ...(options.exact ? { exact: true } : {}),
      }),
  });
  if (!reached.ok || reached.value.kind === "unresolved") return { path };
  if (reached.value.kind === "gone") {
    const { why, by } = reached.value;
    const name = path;
    if (why === "purged")
      return { path, gone: `${name} was emptied from Trash and is gone for good.` };
    if (why === "other_version") {
      return {
        path,
        gone: `${name} names something in the other version of the tree, not this one.`,
      };
    }
    if (!by) return { path, gone: `${name} is in Trash.` };
    const who = readActor(by);
    const remover =
      who.kind === "agent" && who.threadId === ctx.threadId
        ? "you"
        : removerName((await deps.documentRemovals.actors([by]))(by) ?? null);
    return { path, gone: `${name} is in Trash${remover ? `: deleted by ${remover}` : ""}.` };
  }
  const value = reached.value;
  const at = parseToolAddress(value.uri);
  if (at?.mount.kind === "mount" && !visibleMountedPath(at.path))
    return { path, gone: "Path not found." };
  return {
    path: `${leaf ? joinPath(value.uri, leaf) : value.uri}${fragment === undefined ? "" : `#${fragment}`}`,
    delta: value.delta,
    node: value.node,
    ...(value.kept ? { kept: value.kept } : {}),
  };
}
