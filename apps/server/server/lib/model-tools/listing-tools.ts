import { isReservedCommentPath, parseToolAddress } from "@meridian/contracts/address";
import type { DocumentId } from "@meridian/contracts/runtime";
import { segmentOf } from "@meridian/project-tree";
import type { ContextFileEntry } from "../../domains/context/index.js";
import { compileAddressGlob } from "../../domains/context/index.js";
import { listingDelta } from "../../domains/context/tree-commands/names-shown.js";
import {
  isSkillsUri,
  type LsEntry,
  type LsResult,
  type LsToolInput,
  listSkillDir,
  type ResultEvidence,
  skillsRootEntries,
  sortLsEntries,
  type ToolHandlerContext,
} from "../../domains/runtime/index.js";
import { RESERVED_COMMENT_PATH_MESSAGE } from "./document-tools.js";
import { containerReadonly, liveListing } from "./file-access.js";
import { areaOfPath, namesEvidence, type Reached, reachShown } from "./shown-paths.js";
import {
  contextToolError,
  isToolError,
  resolveToolCall,
  type ToolCall,
  type ToolErrorOutput,
  type ToolWiringDeps,
  toolError,
} from "./tool-context.js";

function listedDocumentIds(rows: readonly { documentId?: string }[]): DocumentId[] {
  return rows.flatMap((row) => (row.documentId ? [row.documentId as DocumentId] : []));
}

export function createLsHandler(deps: ToolWiringDeps) {
  return async (
    input: unknown,
    ctx: ToolHandlerContext,
  ): Promise<LsResult | (ToolErrorOutput & { evidence?: ResultEvidence })> => {
    const { path, glob, verbose = false, version } = input as LsToolInput;
    const filter = glob === undefined ? undefined : compileAddressGlob(glob);
    if (filter && !filter.ok)
      return toolError({ code: "invalid_arguments", message: `Invalid glob: ${filter.error}` });
    const matches = (entry: { uri: string }) => !filter || filter.value(entry.uri);
    if (path && isSkillsUri(path)) {
      const skills = await listSkillDir(deps, ctx.threadId, path);
      return { uri: skills.uri, entries: sortLsEntries(skills.entries.filter(matches)) };
    }
    const call = await resolveToolCall(deps, "ls", ctx, version);
    if (isToolError(call)) return call;
    const { context, principal } = call;
    const reached = path
      ? await reachShown(deps, call, ctx, path, { ...(version ? { version } : {}) })
      : null;
    if (path && isReservedCommentPath(reached?.path ?? path)) {
      return toolError({ message: RESERVED_COMMENT_PATH_MESSAGE });
    }
    if (path && reached?.gone) return toolError({ code: "not_found", message: reached.gone });
    if (reached?.node && reached.node.kind !== "folder") {
      return toolError({
        message: `${reached.path} is a ${reached.node.kind}, not a folder.`,
      });
    }
    const result = await context.port.list(reached?.path ?? path, { wordCounts: verbose });
    if (!result.ok) {
      const requestedPath = path?.trim();
      return contextToolError(
        "ls",
        result.error,
        result.error.code === "not_found"
          ? requestedPath?.startsWith("~/")
            ? requestedPath
            : result.error.uri
          : undefined,
      );
    }
    const listed = result.value.entries.filter(
      (entry) => !isReservedCommentPath(entry.uri) && matches(entry),
    );
    const address = path ? parseToolAddress(path) : null;
    const mounted = address?.mount.kind === "mount" ? address.mount : null;
    const at = liveListing(version);
    const access = await deps.fileAccess.listAccess(principal, listedDocumentIds(listed), {
      ...(at ? { destination: at } : {}),
    });
    const folderReadonly =
      path && (!mounted || mounted.alias)
        ? await containerReadonly(deps, principal, context, path, at)
        : undefined;
    const entries = await Promise.all(
      listed.map(async (entry): Promise<LsEntry[]> => {
        if (entry.kind === "directory") {
          const readonly =
            folderReadonly ?? (await containerReadonly(deps, principal, context, entry.uri, at));
          return [
            {
              uri: entry.uri,
              title: entry.title,
              ...(entry.archived ? { archived: true } : {}),
              kind: "directory",
              readonly: readonly ?? entry.readonly ?? false,
            },
          ];
        }
        const decision = entry.documentId ? access.get(entry.documentId as DocumentId) : undefined;
        if (!decision) return [];
        return [
          { ...lsFile(entry, verbose), readonly: entry.readonly || decision.level !== "edit" },
        ];
      }),
    );
    const listing = entries.flat();
    if (path) {
      const names = await listedNames(call, path, reached, version, listing);
      return {
        uri: result.value.uri,
        entries: listing,
        ...(names ? { evidence: { shown: [], ...names } } : {}),
      };
    }
    return {
      uri: null,
      entries: [...listing, ...(await skillsRootEntries(deps, ctx.threadId)).filter(matches)],
    };
  };
}

async function listedNames(
  call: ToolCall,
  path: string,
  reached: Reached | null,
  version: LsToolInput["version"],
  listing: readonly LsEntry[],
) {
  const parts = areaOfPath(path);
  if (!parts) return null;
  const read = await call.context.port.readTree(parts.area, {
    ...(version ? { version } : {}),
    read: (scope) => {
      const folder = reached?.node?.id ?? scope.root;
      const listed = new Set(
        listing.map((entry) =>
          entry.uri.replace(/\/$/, "").slice(entry.uri.replace(/\/$/, "").lastIndexOf("/") + 1),
        ),
      );
      return listingDelta(scope.list, scope.writer.view(scope.view), folder, (node) =>
        listed.has(segmentOf(node)),
      );
    },
  });
  return read.ok ? namesEvidence(read.value) : null;
}

function lsFile(entry: ContextFileEntry, verbose: boolean): Omit<LsEntry, "readonly"> {
  const text = entry.editable;
  return {
    uri: entry.uri,
    kind: "file",
    ...(text ? {} : { fileType: entry.fileType }),
    ...(verbose && text && entry.wordCount !== undefined ? { wordCount: entry.wordCount } : {}),
    ...(verbose && !text && entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}),
    ...(verbose && entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
  };
}
