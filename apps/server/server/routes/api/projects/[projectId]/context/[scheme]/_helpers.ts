import type { ProjectId } from "@meridian/contracts";
import { isReservedCommentPath } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { isProjectContextTreeScheme, type SourceOwnerHandle } from "@meridian/contracts/protocol";
import type { ThreadId, UserId } from "@meridian/contracts/runtime";
import type { H3Event } from "nitro/h3";
import { createError, getQuery, getRouterParam } from "nitro/h3";
import { contextPortForProjectBrowse } from "../../../../../../domains/context/context-port-resolution.js";
import type { ContextPort } from "../../../../../../domains/context/index.js";
import {
  type FileTarget,
  isFileAccessDenied,
} from "../../../../../../domains/file-policy/index.js";
import { requireSpaceRole } from "../../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import type { AppServices } from "../../../../../../lib/compose.js";
import { throwContextWorkMissingHttpError } from "../../../../../../lib/context-error-http.js";
import { parseContextMutationPath } from "../../../../../../lib/context-mutation-validation.js";
import {
  containerTarget,
  requireFileGrant,
  withEditGrants,
} from "../../../../../../lib/file-access-http.js";
import type { UserLimit } from "../../../../../../lib/rate-limit.js";

export function parseScheme(value: string): ProjectContextTreeScheme {
  if (isProjectContextTreeScheme(value)) return value;
  throw createError({ statusCode: 400, message: `Unsupported context scheme: ${value}` });
}

export type ResolvedContextRoute = {
  app: AppServices;
  userId: string;
  projectId: string;
  scheme: ProjectContextTreeScheme;
  workId: string | null;
  authority: SourceOwnerHandle;
  port: ContextPort;
  container: FileTarget;
  edit<T>(targets: readonly FileTarget[], operation: () => Promise<T>): Promise<T>;
};

export async function resolveContextRoute(
  event: H3Event,
  limit?: UserLimit,
  schemeOverride?: ProjectContextTreeScheme,
): Promise<ResolvedContextRoute> {
  const { app, user } = await requireAppUser(event, limit);
  const projectId = getRouterParam(event, "projectId") ?? "";
  await requireSpaceRole(
    { projects: app.projectRepo },
    projectId,
    user.userId,
    event.req.method === "GET" ? "read" : "edit",
  );
  const userId = user.userId;
  const scheme = schemeOverride ?? parseScheme(getRouterParam(event, "scheme") ?? "");
  const query = getQuery(event);
  const rootThreadId = typeof query.rootThreadId === "string" ? query.rootThreadId : null;
  if (rootThreadId && (scheme !== "scratch" || query.workId))
    throw createError({ statusCode: 400, message: "Choose one Scratch owner" });
  const chatId = typeof query.chatId === "string" ? query.chatId : null;
  if (chatId && (scheme !== "uploads" || query.workId || rootThreadId))
    throw createError({ statusCode: 400, message: "Choose one uploads owner" });
  const workId = typeof query.workId === "string" ? query.workId : null;
  const deps = {
    contextPorts: app.contextPorts,
    works: app.workRepo,
    workAuthorityResolver: app.workAuthorityResolver,
  };
  const port = await contextPortForProjectBrowse({
    deps,
    projectId,
    userId,
    workId,
    rootThreadId,
    chatId,
  });
  if (!port) throwContextWorkMissingHttpError();
  let authority: SourceOwnerHandle = { kind: "contextual" };
  if (rootThreadId) {
    const lineage = await app.contextPorts.lineages.byId(projectId, rootThreadId);
    if (!lineage) throw createError({ statusCode: 404, message: "Chat not found" });
    authority = { kind: "lineage", rootThreadRef: lineage.rootThreadRef };
  } else if (chatId) {
    const chat = await app.contextPorts.topPrimaryChats.resolveTopPrimaryChat(chatId as ThreadId);
    authority = chat ? { kind: "chat", chatRef: chat.chatRef } : { kind: "contextual" };
  } else if (scheme === "uploads") {
    throw createError({ statusCode: 400, message: "Uploads belong to a chat" });
  } else if (scheme === "scratch") {
    if (!workId)
      throw createError({ statusCode: 400, message: "Scratch belongs to a Work or a chat" });
    else {
      const resolved = await app.workAuthorityResolver.byId(projectId, workId);
      if (!resolved) {
        throwContextWorkMissingHttpError();
      }
      authority = resolved;
    }
  }
  if (
    scheme === "scratch" &&
    !rootThreadId &&
    !("workHandle" in authority && authority.workHandle !== null)
  )
    throw createError({ statusCode: 400, message: "Scratch requires a chat or named Work" });
  const container: FileTarget = rootThreadId
    ? {
        kind: "container",
        mount: { kind: "scratch", mode: "edit" },
        owner: { scope: "lineage", projectId, rootThreadId },
      }
    : await containerTarget(app.workRepo, { projectId, userId, scheme, path: "", workId, chatId });
  const edit = async <T>(targets: readonly FileTarget[], operation: () => Promise<T>) => {
    const grants = [];
    for (const target of targets) {
      grants.push(await requireFileGrant(app.fileAccess, userId, target, "edit"));
    }
    return withEditGrants(app.fileAccess, grants, operation);
  };
  return {
    app,
    userId,
    projectId,
    scheme,
    workId,
    authority,
    port,
    container,
    edit,
  };
}

export async function contextDocumentAddress(
  event: H3Event,
  schemeOverride?: ProjectContextTreeScheme,
) {
  const { app, projectId, userId, scheme, workId } = await resolveContextRoute(
    event,
    undefined,
    schemeOverride,
  );
  const query = getQuery(event);
  const resolved = await app.documentAddresses.resolve({
    projectId: projectId as ProjectId,
    userId,
    scheme,
    workId,
    rootThreadId: typeof query.rootThreadId === "string" ? query.rootThreadId : null,
    chatThreadId: typeof query.chatId === "string" ? query.chatId : null,
    path: parseContextMutationPath(query.path, "path"),
  });
  if (
    resolved.kind === "unavailable" ||
    isReservedCommentPath(resolved.document.entry.path.join("/"))
  )
    return { kind: "unavailable" } as const;
  const grant = await app.fileAccess.authorize(
    { accountId: userId as UserId },
    { kind: "document", documentId: resolved.document.documentId },
    "read",
  );
  return isFileAccessDenied(grant) ? ({ kind: "unavailable" } as const) : resolved;
}
