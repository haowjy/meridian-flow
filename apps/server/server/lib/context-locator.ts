import { makeAddress, parseToolAddress } from "@meridian/contracts/address";
import { isUnownedSource, sourcePathOf } from "@meridian/contracts/protocol";
import type { ProjectId, ThreadId, UserId, WorkId } from "@meridian/contracts/runtime";
import type { ResolvedWorkAuthority } from "@meridian/contracts/works";
import { createError } from "nitro/h3";
import { projectBrowseContextUri } from "../domains/context/browse-layer-scheme.js";
import {
  type ContextError,
  invalidAddress,
  type ProjectContextFsScheme,
  type UnifiedContextPortFactory,
  type WorkScopedContextFsScheme,
} from "../domains/context/index.js";
import {
  type FileAccess,
  type FileTarget,
  isFileAccessDenied,
} from "../domains/file-policy/index.js";
import type { ProjectWorkAuthorityResolver } from "../domains/projects/index.js";
import { Err, Ok, type Result } from "../shared/result.js";
import { contextErrorToHttp, throwContextWorkMissingHttpError } from "./context-error-http.js";
import { mountedContainer } from "./file-targets.js";

export type ProjectLocator = {
  scope: "project";
  scheme: ProjectContextFsScheme;
  path: string;
};

export type WorkLocator = {
  scope: "work";
  scheme: WorkScopedContextFsScheme;
  workId: string;
  path: string;
};

export type LineageLocator = {
  scope: "lineage";
  scheme: "scratch";
  rootThreadId: string;
  path: string;
};

type MountedLocator = { scope: "mount"; scheme: "space"; alias: string; path: string };

export type ContextLocator = ProjectLocator | WorkLocator | LineageLocator | MountedLocator;

export type ResolvedWorkLocator = Omit<WorkLocator, "workId"> & {
  authority: ResolvedWorkAuthority;
};
export type ResolvedLineageLocator = LineageLocator & {
  authority: { kind: "lineage"; rootThreadRef: string };
};
export type ResolvedContextLocator =
  | ProjectLocator
  | ResolvedWorkLocator
  | ResolvedLineageLocator
  | MountedLocator;

export function locatorUri(locator: ResolvedContextLocator, path = locator.path): string {
  if (locator.scope === "mount")
    return makeAddress({ kind: "mount", alias: locator.alias }, path).normalized;
  return locator.scope !== "project"
    ? projectBrowseContextUri(locator.scheme, path, locator.authority)
    : projectBrowseContextUri(locator.scheme, path);
}

export function containerOf(
  locator: ResolvedContextLocator | ChatLocator,
  { projectId, userId }: { projectId: string; userId: string },
): FileTarget {
  if (locator.scope === "mount")
    return mountedContainer({ spaceId: projectId, alias: locator.alias, path: locator.path });
  if (locator.scope === "chat")
    return {
      kind: "container",
      mount: { kind: "uploads", mode: "read" },
      owner: {
        scope: "chat",
        projectId: projectId as ProjectId,
        threadId: locator.chatId as ThreadId,
      },
    };
  return locator.scope === "project"
    ? {
        kind: "container",
        mount: {
          kind: locator.scheme === "home" ? "home" : "space",
          mode: locator.scheme === "home" ? "edit" : "draftable",
        },
        owner:
          locator.scheme === "home"
            ? { scope: "account", userId: userId as UserId }
            : { scope: "project", projectId: projectId as ProjectId },
      }
    : locator.scope === "lineage"
      ? {
          kind: "container",
          mount: { kind: "scratch", mode: "edit" },
          owner: {
            scope: "lineage",
            projectId,
            rootThreadId: locator.rootThreadId,
          },
        }
      : {
          kind: "container",
          mount: { kind: "scratch", mode: "edit" },
          owner: { scope: "work", workId: locator.authority.workId as WorkId },
        };
}

export type ChatLocator = { scope: "chat"; scheme: "uploads"; chatId: string; path: string };

export type LocatorRefusal =
  | { reason: "invalid_uri"; error: ContextError }
  | { reason: "work_missing" }
  | { reason: "chat_missing" };

export type LocatorDeps = {
  contextPorts: UnifiedContextPortFactory;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
};

export async function resolveLocatorUri(
  deps: LocatorDeps,
  projectId: string,
  uri: string,
): Promise<Result<ResolvedContextLocator | ChatLocator, LocatorRefusal>> {
  const address = parseToolAddress(uri);
  if (address?.mount.kind === "mount")
    return Ok({ scope: "mount", scheme: "space", alias: address.mount.alias, path: address.path });
  const source = address && sourcePathOf(address);
  if (!address || !source)
    return Err({ reason: "invalid_uri", error: invalidAddress(uri, address) });
  const { mount } = address;
  const { path, scheme } = source;
  const owner = mount.kind === "scratch" ? mount.owner : undefined;
  if (owner?.kind === "work") {
    const resolved = await deps.workAuthorityResolver.byHandle(projectId, owner.workHandle);
    if (!resolved) return Err({ reason: "work_missing" });
    return Ok({ scope: "work", scheme: "scratch", path, authority: resolved });
  }
  if (owner?.kind === "chat") {
    const lineage = await deps.contextPorts.lineages.rootForThreadRef(projectId, owner.chatRef);
    if (!lineage) return Err({ reason: "chat_missing" });
    return Ok({
      scope: "lineage",
      scheme: "scratch",
      path,
      rootThreadId: lineage.rootThreadId,
      authority: { kind: "lineage", rootThreadRef: lineage.rootThreadRef },
    });
  }
  if (mount.kind === "uploads" && mount.chatRef) {
    const chat = await deps.contextPorts.chats.byRef(projectId, mount.chatRef);
    if (!chat?.live) return Err({ reason: "chat_missing" });
    return Ok({ scope: "chat", scheme: "uploads", chatId: chat.chatId, path });
  }
  if (!isUnownedSource(scheme)) return Err({ reason: "work_missing" });
  return Ok({ scope: "project", scheme, path });
}

export async function resolveLocator(
  deps: LocatorDeps,
  projectId: string,
  locator: ContextLocator,
): Promise<Result<ResolvedContextLocator, LocatorRefusal>> {
  if (locator.scope === "project" || locator.scope === "mount") return Ok(locator);
  if (locator.scope === "lineage") {
    const lineage = await deps.contextPorts.lineages.byId(projectId, locator.rootThreadId);
    if (!lineage) return Err({ reason: "chat_missing" });
    return Ok({ ...locator, authority: { kind: "lineage", rootThreadRef: lineage.rootThreadRef } });
  }
  const authority = await deps.workAuthorityResolver.byId(projectId, locator.workId);
  if (!authority) return Err({ reason: "work_missing" });
  return Ok({ scope: "work", scheme: locator.scheme, path: locator.path, authority });
}

export async function containerOfUri(
  deps: LocatorDeps,
  request: { projectId: string; userId: string },
  uri: string,
): Promise<FileTarget | null> {
  const resolved = await resolveLocatorUri(deps, request.projectId, uri);
  return resolved.ok ? containerOf(resolved.value, request) : null;
}

export function canCommandContextUri(
  deps: LocatorDeps & { fileAccess: Pick<FileAccess, "authorize"> },
  input: { projectId: string; userId: string },
): (uri: string) => Promise<boolean> {
  return async (uri) => {
    const target = await containerOfUri(deps, input, uri);
    if (!target) return false;
    const grant = await deps.fileAccess.authorize(
      { accountId: input.userId as UserId },
      target,
      "command",
    );
    return !isFileAccessDenied(grant);
  };
}

export function throwLocatorRefusal(refusal: LocatorRefusal): never {
  if (refusal.reason === "invalid_uri") contextErrorToHttp(refusal.error);
  if (refusal.reason === "work_missing") throwContextWorkMissingHttpError();
  throw createError({ statusCode: 404, message: "Chat not found" });
}
