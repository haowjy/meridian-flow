import { splitDocumentFile } from "@meridian/agent-edit/integration";
import { mountMode, parseToolAddress } from "@meridian/contracts/address";
import { type ProjectContextTreeScheme, sourceMount } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, ThreadId, UserId, WorkId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import type { ThreadContextResolution } from "../domains/context/context-port-resolution.js";
import type { FileTarget } from "../domains/file-policy/index.js";
import type { WorkRepository } from "../domains/projects/index.js";

function throughSpaceMount(spaceId: string, uri: string) {
  const address = parseToolAddress(uri);
  return address?.mount.kind === "mount"
    ? { spaceId, alias: address.mount.alias, path: address.path }
    : undefined;
}

export function documentTarget(
  documentId: string,
  address?: { spaceId: string; uri: string },
): FileTarget {
  const through = address && throughSpaceMount(address.spaceId, address.uri);
  return {
    kind: "document",
    documentId: documentId as DocumentId,
    ...(through ? { through } : {}),
  };
}

export function mountedContainer(through: NonNullable<FileTarget["through"]>): FileTarget {
  return {
    kind: "container",
    mount: { kind: "mount", mode: "read" },
    owner: { scope: "project", projectId: through.spaceId as ProjectId },
    through,
  };
}

export async function containerTarget(
  works: Pick<WorkRepository, "findNoWork">,
  input: {
    projectId: string;
    userId: string;
    scheme: ProjectContextTreeScheme;
    path: string;
    workId: string | null;
    chatId?: string | null;
  },
): Promise<FileTarget> {
  const at = sourceMount(input.scheme);
  const mount = { kind: at.kind, mode: mountMode({ mount: at, path: input.path }) };
  if (input.scheme === "uploads" && input.chatId) {
    return {
      kind: "container",
      mount,
      owner: {
        scope: "chat",
        projectId: input.projectId as ProjectId,
        threadId: input.chatId as ThreadId,
      },
    };
  }
  if (input.scheme === "home")
    return {
      kind: "container",
      mount,
      owner: { scope: "account", userId: input.userId as UserId },
    };
  if (mount.kind === "space") {
    return {
      kind: "container",
      mount,
      owner: { scope: "project", projectId: input.projectId as ProjectId },
    };
  }
  const workId = input.workId ?? (await works.findNoWork(input.projectId))?.id;
  if (!workId) throw createError({ statusCode: 404, message: "Work not found" });
  return {
    kind: "container",
    mount,
    owner: { scope: "work", workId: workId as WorkId },
  };
}

export async function threadContainerTarget(
  resolution: Pick<
    ThreadContextResolution,
    | "thread"
    | "primaryWorkId"
    | "workAuthorities"
    | "scratchOwner"
    | "scratchLineages"
    | "uploadsOwner"
    | "uploadChats"
  >,
  path: string,
): Promise<FileTarget | null> {
  const address = parseToolAddress(splitDocumentFile(path).filePath);
  if (!address) return null;
  if (address.mount.kind === "mount")
    return mountedContainer({
      spaceId: resolution.thread.projectId,
      alias: address.mount.alias,
      path: address.path,
    });
  const { mount: at } = address;
  const mount = { kind: at.kind, mode: mountMode(address) };
  const { thread, primaryWorkId, workAuthorities } = resolution;
  if (at.kind === "home")
    return {
      kind: "container",
      mount,
      owner: { scope: "account", userId: thread.userId as UserId },
    };
  if (at.kind === "space") {
    return {
      kind: "container",
      mount,
      owner: { scope: "project", projectId: thread.projectId as ProjectId },
    };
  }
  if (at.kind === "uploads") {
    const chat = at.chatRef
      ? await resolution.uploadChats?.byRef(thread.projectId, at.chatRef)
      : resolution.uploadsOwner;
    return chat && (!("live" in chat) || chat.live)
      ? {
          kind: "container",
          mount,
          owner: {
            scope: "chat",
            projectId: thread.projectId as ProjectId,
            threadId: chat.chatId as ThreadId,
          },
        }
      : null;
  }
  if (at.owner?.kind === "chat") {
    const lineage = await resolution.scratchLineages?.rootForThreadRef(
      thread.projectId,
      at.owner.chatRef,
    );
    return lineage
      ? {
          kind: "container",
          mount,
          owner: {
            scope: "lineage",
            projectId: thread.projectId,
            rootThreadId: lineage.rootThreadId,
          },
        }
      : null;
  }
  if (!at.owner && resolution.scratchOwner?.scope === "lineage") {
    return { kind: "container", mount, owner: resolution.scratchOwner };
  }
  const workId =
    at.owner?.kind === "work" ? workAuthorities.get(at.owner.workHandle)?.workId : primaryWorkId;
  return workId
    ? { kind: "container", mount, owner: { scope: "work", workId: workId as WorkId } }
    : null;
}
