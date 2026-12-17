import type { ThreadId, UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import {
  contextPortForThread,
  resolveRetainedThreadContext,
} from "../domains/context/context-port-resolution.js";
import type { UnifiedContextPortFactory } from "../domains/context/unified-context-port-factory.js";
import type { FileAccess, FileDestination } from "../domains/file-policy/index.js";
import type { ProjectWorkAuthorityResolver, WorkRepository } from "../domains/projects/index.js";
import {
  requireThreadOwner,
  type ThreadRepository,
  type ThreadWorksRepository,
} from "../domains/threads/index.js";
import { contextErrorToHttp } from "./context-error-http.js";
import { requireFileGrant, withEditGrants } from "./file-access-http.js";
import { documentTarget } from "./file-targets.js";
import { requireRequestId } from "./request-id.js";

export interface ThreadContextRouteDeps {
  contextPorts: UnifiedContextPortFactory;
  fileAccess: Pick<FileAccess, "authorize" | "confirmEdit">;
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  threadWorks: Pick<ThreadWorksRepository, "findPrimary">;
  works: Pick<WorkRepository, "listByProject" | "findNoWork" | "findById">;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
}

async function resolveThreadContextPort(
  deps: ThreadContextRouteDeps,
  threadId: ThreadId,
  userId: UserId,
  options: { destination?: FileDestination; read?: boolean } = {},
) {
  await requireThreadOwner({ threads: deps.threads }, threadId, userId, { read: options.read });
  const resolution = await resolveRetainedThreadContext(
    {
      ...deps,
      scratchLineages: deps.contextPorts.lineages,
      topPrimaryChats: deps.contextPorts.topPrimaryChats,
      uploadChats: deps.contextPorts.chats,
    },
    threadId,
  );
  if (!resolution?.primaryWorkAuthority) {
    throw createError({ statusCode: 404, message: "Thread not found" });
  }
  return { resolution, port: contextPortForThread(deps.contextPorts, resolution, options) };
}

export async function readThreadContextDocument(
  deps: ThreadContextRouteDeps,
  input: { threadId: ThreadId; userId: UserId; uri: string },
) {
  const threadId = requireRequestId(input.threadId, "threadId") as ThreadId;
  const context = await resolveThreadContextPort(deps, threadId, input.userId, { read: true });
  const ref = await context.port.stat(input.uri);
  if (!ref.ok) contextErrorToHttp(ref.error);
  if (ref.value.documentId) {
    await requireFileGrant(
      deps.fileAccess,
      input.userId,
      documentTarget(ref.value.documentId, {
        spaceId: context.resolution.thread.projectId,
        uri: ref.value.uri,
      }),
      "read",
    );
  }
  const result = await context.port.read(input.uri);
  if (!result.ok) contextErrorToHttp(result.error);
  return {
    documentId: result.value.documentId,
    uri: result.value.uri,
    markdown: result.value.content,
  };
}

export async function writeThreadContextDocument(
  deps: ThreadContextRouteDeps,
  input: { threadId: ThreadId; userId: UserId; uri: string; markdown: string },
) {
  const threadId = requireRequestId(input.threadId, "threadId") as ThreadId;
  const context = await resolveThreadContextPort(deps, threadId, input.userId, {
    destination: { kind: "live" },
  });
  const ref = await context.port.stat(input.uri);
  if (!ref.ok) contextErrorToHttp(ref.error);
  const { documentId } = ref.value;
  if (!documentId) throw createError({ statusCode: 404, message: "Document not found" });
  const grant = await requireFileGrant(
    deps.fileAccess,
    input.userId,
    documentTarget(documentId, {
      spaceId: context.resolution.thread.projectId,
      uri: ref.value.uri,
    }),
    "edit",
  );
  const result = await withEditGrants(deps.fileAccess, [grant], () =>
    context.port.write(input.uri, input.markdown, {
      documentId,
      origin: { type: "human", userId: input.userId, threadId },
    }),
  );
  if (!result.ok) contextErrorToHttp(result.error);
  return result.value;
}
