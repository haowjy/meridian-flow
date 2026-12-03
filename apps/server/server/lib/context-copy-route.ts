import { type DraftId, type DraftOwner, isDraftId } from "@meridian/contracts";
import { formatAddress, parseToolAddress } from "@meridian/contracts/address";
import { parseHandle } from "@meridian/contracts/handles";
import type {
  ContextDestinationParent,
  ContextSiblingPosition,
  CopyContextEntriesResult,
  CopyContextEntryView,
} from "@meridian/contracts/protocol";
import { isProjectContextTreeScheme } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, ThreadId, UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import type { Drafts } from "../domains/collab/index.js";
import {
  type ContextCopyRequest,
  type CopySourceView,
  contextPortForProjectAuthorities,
  type ProjectContextAvailabilityPort,
  type UnifiedContextPortFactory,
} from "../domains/context/index.js";
import type { FileAccess, FileTarget } from "../domains/file-policy/index.js";
import {
  type ProjectRepository,
  type ProjectWorkAuthorityResolver,
  requireSpaceRole,
} from "../domains/projects/index.js";
import { parseDestinationParent, parseSiblingPosition } from "./context-destination.js";
import { contextErrorToHttp, throwContextWorkMissingHttpError } from "./context-error-http.js";
import {
  type ContextLocator,
  canCommandContextUri,
  containerOf,
  locatorUri,
  type ResolvedContextLocator,
  resolveLocator as resolveLocatorFor,
  resolveLocatorUri,
  throwLocatorRefusal,
} from "./context-locator.js";
import {
  parseContextMutationName,
  parseContextMutationPath,
} from "./context-mutation-validation.js";
import { documentTarget, requireFileGrant, withEditGrants } from "./file-access-http.js";
import { requireRequestId } from "./request-id.js";

export interface ContextCopyRouteDeps {
  fileAccess: Pick<FileAccess, "authorize" | "confirmEdit">;
  availability: ProjectContextAvailabilityPort;
  projectRepo: ProjectRepository;
  contextPorts: UnifiedContextPortFactory;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
  drafts: Pick<Drafts, "ownerOf">;
}

type CopySourceLocator =
  | ContextLocator
  | { scope: "chat"; scheme: "uploads"; chatRef: string; path: string };

type CopyDestinationLocator =
  | ContextLocator
  | { scope: "folder"; folderId: string; createFolders?: string[] };

interface ParsedCopySource {
  locator: CopySourceLocator;
  expected: { kind: "file" | "folder"; nodeId: string };
  view: CopyContextEntryView;
  copyId?: string;
}

interface ParsedCopy {
  operationId: string;
  sources: ParsedCopySource[];
  destination: CopyDestinationLocator;
  destinationView: CopyContextEntryView;
  destinationParent?: ContextDestinationParent;
  position?: ContextSiblingPosition;
}

export function parseContextCopy(input: { body: unknown }): ParsedCopy {
  if (!input.body || typeof input.body !== "object") {
    throw createError({ statusCode: 400, message: "Request body must be an object" });
  }
  const body = input.body as Record<string, unknown>;
  if (!Array.isArray(body.sources) || body.sources.length === 0) {
    throw createError({ statusCode: 400, message: "A copy needs at least one source" });
  }
  const sources = body.sources.map(parseSource);
  const copyIds = new Set<string>();
  for (const source of sources) {
    if (!source.copyId) continue;
    if (copyIds.has(source.copyId)) {
      throw createError({ statusCode: 400, message: "`sources[].copyId` values must be distinct" });
    }
    copyIds.add(source.copyId);
  }
  return {
    operationId:
      body.commandId === undefined
        ? requireRequestId(body.operationId, "operationId")
        : requireRequestId(body.commandId, "commandId"),
    sources,
    destination: parseDestination(body),
    destinationView: parseView(body.destinationView),
    ...(body.destinationParent === undefined
      ? {}
      : { destinationParent: parseDestinationParent(body.destinationParent) }),
    ...(body.position === undefined ? {} : { position: parseSiblingPosition(body.position) }),
  };
}

function parseSource(raw: unknown): ParsedCopySource {
  if (!raw || typeof raw !== "object") {
    throw createError({ statusCode: 400, message: "Each source must be an object" });
  }
  const source = raw as Record<string, unknown>;
  const expected = source.expected as Record<string, unknown> | undefined;
  if (
    !expected ||
    (expected.kind !== "file" && expected.kind !== "folder") ||
    typeof expected.nodeId !== "string" ||
    !expected.nodeId.trim()
  ) {
    throw createError({ statusCode: 400, message: "Each source names its expected identity" });
  }
  const view = parseView(source.view);
  return {
    locator: parseSourceLocator(source),
    expected: { kind: expected.kind, nodeId: expected.nodeId },
    view,
    ...(source.copyId === undefined
      ? {}
      : { copyId: requireRequestId(source.copyId, "sources[].copyId") }),
  };
}

function parseSourceLocator(source: Record<string, unknown>): CopySourceLocator {
  const scheme = source.scheme;
  if (!isProjectContextTreeScheme(scheme)) {
    throw createError({ statusCode: 400, message: "Context scheme is invalid" });
  }
  const path = parseContextMutationPath(source.path, "sources[].path");
  if (source.mountAlias !== undefined) return mountLocator(scheme, source.mountAlias, path);
  if (scheme === "uploads") {
    if (source.chatRef === undefined) {
      throw createError({
        statusCode: 400,
        message: "An uploads source names the chat it belongs to (`chatRef`)",
      });
    }
    if (typeof source.chatRef !== "string" || parseHandle(source.chatRef)?.kind !== "chat") {
      throw createError({
        statusCode: 400,
        message: "`sources[].chatRef` must be a chat handle like c12",
      });
    }
    return { scope: "chat", scheme: "uploads", chatRef: source.chatRef, path };
  }
  const workId = parseWorkId(source.workId, "sources[].workId");
  if (source.rootThreadId != null) {
    if (scheme !== "scratch" || workId) {
      throw createError({ statusCode: 400, message: "Choose one Scratch owner" });
    }
    return {
      scope: "lineage",
      scheme: "scratch",
      path,
      rootThreadId: requireRequestId(source.rootThreadId, "sources[].rootThreadId"),
    };
  }
  if (scheme === "scratch") {
    if (!workId) throwContextWorkMissingHttpError();
    return { scope: "work", scheme, workId, path };
  }
  if (workId !== null) {
    throw createError({ statusCode: 400, message: "`workId` is not valid for this scheme" });
  }
  return { scope: "project", scheme, path };
}

function mountLocator(scheme: string, alias: unknown, path: string): ContextLocator {
  if (
    scheme !== "space" ||
    typeof alias !== "string" ||
    !alias ||
    alias.includes("/") ||
    alias === "." ||
    alias === ".."
  )
    throw createError({ statusCode: 400, message: "A mounted source names one Space alias" });
  return { scope: "mount", scheme: "space", alias, path };
}

function parseView(raw: unknown): CopyContextEntryView {
  if (raw === undefined) return { kind: "live" };
  if (!raw || typeof raw !== "object") {
    throw createError({ statusCode: 400, message: "Source view is invalid" });
  }
  const view = raw as Record<string, unknown>;
  if (view.kind === "live") return { kind: "live" };
  if (view.kind === "draft") {
    if (!isDraftId(view.draft)) {
      throw createError({ statusCode: 400, message: "A draft view names its draft" });
    }
    return { kind: "draft", draft: view.draft };
  }
  throw createError({ statusCode: 400, message: "Source view is invalid" });
}

function parseDestination(body: Record<string, unknown>): CopyDestinationLocator {
  const parent = body.destinationParent as Record<string, unknown> | null | undefined;
  if (parent?.kind === "folder") {
    return {
      scope: "folder",
      folderId: requireRequestId(parent.folderId, "destinationParent.folderId"),
      ...(Array.isArray(parent.createFolders)
        ? {
            createFolders: parent.createFolders.map((segment) =>
              parseContextMutationName(segment, "destinationParent.createFolders"),
            ),
          }
        : {}),
    };
  }
  const scheme = body.destinationScheme;
  if (!isProjectContextTreeScheme(scheme)) {
    throw createError({ statusCode: 400, message: "Destination scheme is invalid" });
  }
  if (scheme === "uploads") throw uploadsOutOnly();
  const path = parseContextMutationPath(body.destinationFolderPath, "destinationFolderPath", {
    allowRoot: true,
  });
  if (body.destinationMountAlias !== undefined)
    return mountLocator(scheme, body.destinationMountAlias, path);
  const workId = parseWorkId(body.destinationWorkId, "destinationWorkId");
  if (body.destinationRootThreadId != null) {
    if (scheme !== "scratch" || workId) {
      throw createError({ statusCode: 400, message: "Choose one Scratch owner" });
    }
    return {
      scope: "lineage",
      scheme: "scratch",
      path,
      rootThreadId: requireRequestId(body.destinationRootThreadId, "destinationRootThreadId"),
    };
  }
  if (scheme === "scratch") {
    if (!workId) throwContextWorkMissingHttpError();
    return { scope: "work", scheme, workId, path };
  }
  if (workId !== null) {
    throw createError({ statusCode: 400, message: "`workId` is not valid for this scheme" });
  }
  return { scope: "project", scheme, path };
}

function uploadsOutOnly() {
  return createError({
    statusCode: 400,
    message: "Uploads is out-only: files can be copied out of it, not into it",
  });
}

function parseWorkId(raw: unknown, field: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || raw.trim() === "") {
    throw createError({ statusCode: 400, message: `\`${field}\` must be a non-empty string` });
  }
  return raw.trim();
}

interface ResolvedSource {
  uri: string;
  expected: { kind: "file" | "folder"; nodeId: string };
  view: CopySourceView;
  copyId?: string;
  target: FileTarget;
  held: "live" | "trash" | "gone";
  workId: string | null;
}

export async function handleContextCopyRequest(
  deps: ContextCopyRouteDeps,
  input: { projectId: string; userId: string; body: unknown },
): Promise<CopyContextEntriesResult> {
  await requireSpaceRole({ projects: deps.projectRepo }, input.projectId, input.userId, "edit");
  const copy = parseContextCopy({ body: input.body });

  const owners = new Map<DraftId, DraftOwner>();
  async function draftOwner(view: CopyContextEntryView): Promise<DraftOwner | null> {
    if (view.kind === "live") return null;
    const known = owners.get(view.draft);
    if (known) return known;
    const found = await deps.drafts.ownerOf(view.draft);
    if (found?.draft.projectId !== input.projectId || !found.owner)
      throw createError({ statusCode: 404, message: "Draft not found" });
    owners.set(view.draft, found.owner);
    return found.owner;
  }

  async function resolveLocator(
    locator: ContextLocator,
    options: { destination?: boolean } = {},
  ): Promise<ResolvedContextLocator> {
    const resolved = await resolveLocatorFor(deps, input.projectId, locator);
    if (resolved.ok) return resolved.value;
    if (options.destination && resolved.error.reason === "chat_missing")
      throwContextWorkMissingHttpError();
    return throwLocatorRefusal(resolved.error);
  }

  const sources: ResolvedSource[] = [];
  const workIds = new Set<string>();
  const destinationView: CopySourceView =
    copy.destination.scope === "mount" ? { kind: "live" } : copy.destinationView;
  const destinationOwner = await draftOwner(destinationView);
  let destinationWorkId: string | null = null;
  if (destinationOwner?.kind === "work") destinationWorkId = destinationOwner.workId;
  for (const source of copy.sources) {
    if (source.locator.scope === "chat") {
      const chat = await deps.contextPorts.chats.byRef(input.projectId, source.locator.chatRef);
      if (!chat?.live) throw createError({ statusCode: 404, message: "Chat not found" });
      sources.push({
        uri: uploadsUri(source.locator.chatRef, source.locator.path),
        expected: source.expected,
        view: { kind: "live" },
        ...(source.copyId ? { copyId: source.copyId } : {}),
        target: {
          kind: "container",
          mount: { kind: "uploads", mode: "read" },
          owner: {
            scope: "chat",
            projectId: input.projectId as ProjectId,
            threadId: chat.chatId as ThreadId,
          },
        },
        held: "live",
        workId: null,
      });
      continue;
    }
    const held =
      source.locator.scope === "mount"
        ? null
        : await deps.availability.held(
            {
              projectId: input.projectId as ProjectId,
              node:
                source.expected.kind === "file"
                  ? { kind: "document", id: source.expected.nodeId as DocumentId }
                  : { kind: "folder", id: source.expected.nodeId },
              inTrash: true,
            },
            { userId: input.userId },
          );
    const where =
      held?.kind === "held"
        ? await resolveLocatorUri(deps, input.projectId, held.address.uri)
        : null;
    const resolved =
      where?.ok && where.value.scope !== "chat"
        ? where.value
        : await resolveLocator(source.locator);
    const standing =
      resolved.scope === "mount"
        ? "live"
        : held?.kind === "held"
          ? held.inTrash
            ? "trash"
            : "live"
          : "gone";
    const workId = resolved.scope === "work" ? resolved.authority.workId : null;
    if (workId) workIds.add(workId);
    const view = resolved.scope === "mount" ? { kind: "live" as const } : source.view;
    const owner = await draftOwner(view);
    if (owner?.kind === "work") workIds.add(owner.workId);
    sources.push({
      uri: locatorUri(resolved),
      expected: source.expected,
      view,
      ...(source.copyId ? { copyId: source.copyId } : {}),
      target:
        source.expected.kind === "file"
          ? view.kind === "draft"
            ? {
                kind: "draft",
                documentId: source.expected.nodeId as DocumentId,
                draftId: view.draft,
              }
            : documentTarget(source.expected.nodeId, {
                spaceId: input.projectId,
                uri: locatorUri(resolved),
              })
          : containerOf(resolved, input),
      held: standing,
      workId: workId ?? (owner?.kind === "work" ? owner.workId : null),
    });
  }

  let destinationLocator: ResolvedContextLocator | null = null;
  let destinationFolderId: string | null = null;
  let createFolders: readonly string[] = [];
  if (copy.destination.scope === "folder") {
    destinationFolderId = copy.destination.folderId;
    createFolders = copy.destination.createFolders ?? [];
  } else {
    destinationLocator = await resolveLocator(copy.destination, { destination: true });
    if (destinationLocator.scope === "work")
      destinationWorkId = destinationLocator.authority.workId;
  }
  if (destinationWorkId) workIds.add(destinationWorkId);

  const port = await contextPortForProjectAuthorities({
    deps: {
      contextPorts: deps.contextPorts,
      workAuthorityResolver: deps.workAuthorityResolver,
    },
    projectId: input.projectId,
    userId: input.userId,
    workIds,
    primaryWorkId: destinationWorkId,
  });
  if (!port) throwContextWorkMissingHttpError();

  const folder =
    destinationFolderId === null
      ? null
      : await port.resolveFolderUri(destinationFolderId, destinationView);
  const request = (
    destinationUri: string,
    authorizeDestination?: ContextCopyRequest["authorizeDestination"],
  ): ContextCopyRequest => ({
    operationId: copy.operationId,
    sources: sources.map((source) => ({
      uri: source.uri,
      view: source.view,
      expected: source.expected,
      ...(source.copyId ? { copyId: source.copyId } : {}),
    })),
    destinationUri,
    ...(destinationView.kind === "draft" && destinationOwner
      ? {
          destinationDraft: {
            owner: destinationOwner,
            draftId: destinationView.draft,
            threadId: null,
            userId: input.userId as UserId,
          },
        }
      : {}),
    ...(copy.destinationParent ? { destinationParent: copy.destinationParent } : {}),
    ...(copy.position ? { position: copy.position } : {}),
    ...(authorizeDestination ? { authorizeDestination } : {}),
  });
  if (folder && !folder.ok && folder.error.code === "destination_missing") {
    const left = await port.leftOutForMissingFolder(request(destinationFolderId as string));
    if (!left.ok) contextErrorToHttp(left.error);
    return left.value;
  }
  if (folder && !folder.ok) contextErrorToHttp(folder.error);
  const folderUri = folder?.ok ? folder.value.uri : null;
  if (folderUri !== null) {
    const parsed = parseToolAddress(folderUri);
    if (parsed?.mount.kind === "uploads") throw uploadsOutOnly();
  }
  const destinationUri =
    folderUri === null
      ? locatorUri(destinationLocator as ResolvedContextLocator)
      : joinPath(folderUri, createFolders);
  const resolvedDestination =
    folderUri === null
      ? (destinationLocator as ResolvedContextLocator)
      : await resolveDestinationUri(deps, input.projectId, folderUri);
  if (!resolvedDestination) {
    contextErrorToHttp({ code: "destination_missing", uri: destinationUri });
  }

  await Promise.all(
    sources.flatMap((source) =>
      source.held === "gone"
        ? []
        : [
            requireFileGrant(
              deps.fileAccess,
              input.userId,
              source.target,
              source.held === "trash" ? "command" : "read",
            ),
          ],
    ),
  );
  const editGrant =
    folderUri === null
      ? await requireFileGrant(
          deps.fileAccess,
          input.userId,
          containerOf(resolvedDestination, input),
          "command",
        )
      : null;

  const run = () =>
    port.copy(
      request(destinationUri, folderUri === null ? undefined : canCommandContextUri(deps, input)),
    );

  const result = editGrant ? await withEditGrants(deps.fileAccess, [editGrant], run) : await run();
  if (!result.ok) contextErrorToHttp(result.error);
  return result.value;
}

async function resolveDestinationUri(
  deps: ContextCopyRouteDeps,
  projectId: string,
  uri: string,
): Promise<ResolvedContextLocator | null> {
  const resolved = await resolveLocatorUri(deps, projectId, uri);
  return resolved.ok && resolved.value.scope !== "chat" ? resolved.value : null;
}

function uploadsUri(chatRef: string, path: string): string {
  const clean = path.replace(/^\/+/, "").replace(/\/+$/, "");
  return formatAddress({ mount: { kind: "uploads", chatRef }, path: clean });
}

function joinPath(base: string, segments: readonly string[]): string {
  return segments.length === 0 ? base : [base.replace(/\/+$/, ""), ...segments].join("/");
}
