import {
  formatAddress,
  type Mount,
  PERSONAL_SPACE_ALIAS,
  parseToolAddress,
  visibleMountedPath,
} from "@meridian/contracts/address";
import { parseHandle } from "@meridian/contracts/handles";
import {
  apiProjectDocumentAddressPath,
  apiProjectMountsPath,
  type ContextOwner,
  type DocumentRoom,
  documentAddressSchema,
  documentFilenameAt,
  type ProjectContextTreeScheme,
  projectMountsResponseSchema,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import { CliError, usageError } from "../../core/cli-error";
import type { Session } from "../../core/session";
import { jsonResponse } from "../../core/session";
import { resolveWork } from "../project/resolve";
import { threadAtRef } from "../thread/resolve";
import { lookupPath, Trees } from "./tree-address";

export type ResolvedUri = {
  scheme: ProjectContextTreeScheme;
  spaceMount?: { targetSpaceId: string; mode: "read" | "edit" };
  mount: Mount;
  path: string;
  uri: string;
  workId: string | null;
  rootThreadId: string | null;
  chatRef: string | null;
  chatId: string | null;
};

export function ownerOf(target: ResolvedUri): ContextOwner {
  if (target.chatId) return { chatThreadId: target.chatId };
  if (target.rootThreadId) return { rootThreadId: target.rootThreadId };
  return { workId: target.workId };
}

export async function resolveUri(
  session: Session,
  projectId: string,
  raw: string,
  workOverride?: string,
  chatOverride?: string,
  options: { allowRoot?: boolean } = {},
): Promise<ResolvedUri> {
  const parsed = parseToolAddress(raw);
  if (!parsed) throw usageError(`Invalid URI ${raw}`);
  const location =
    parsed.mount.kind === "mount"
      ? { scheme: "space" as const, path: parsed.path }
      : sourcePathOf(parsed);
  if (!location) throw usageError(`No document source for ${raw}`);
  const { scheme, path } = location;
  if (!path && !options.allowRoot) throw usageError(`URI ${raw} has no path`);
  if (path) {
    const name = documentFilenameAt(parsed);
    if (!name.ok) throw usageError(name.error.message);
  }

  let { mount } = parsed;
  let spaceMount: ResolvedUri["spaceMount"];
  if (mount.kind === "mount") {
    if (!mount.alias || !visibleMountedPath(path))
      throw new CliError("not_found", `No mounted path at ${raw}`);
    const { mounts, personalSpace } = await session.request(
      "GET",
      apiProjectMountsPath(projectId),
      undefined,
      {
        decode: jsonResponse(projectMountsResponseSchema),
      },
    );
    const alias = mount.alias;
    if (alias === PERSONAL_SPACE_ALIAS) {
      if (personalSpace.id === projectId) mount = { kind: "space" };
      else spaceMount = { targetSpaceId: personalSpace.id, mode: "edit" };
    } else {
      spaceMount = mounts.find((entry) => entry.alias === alias);
      if (!spaceMount) throw new CliError("not_found", `No Space attached at ~/spaces/${alias}`);
    }
  }
  let workId: string | null = null;
  let chatRef: string | null = null;
  let rootRef: string | null = null;
  if (mount.kind === "uploads") {
    if (workOverride !== undefined)
      throw usageError("uploads belong to a chat: use --chat <c-handle>");
    chatRef = mount.chatRef ?? null;
    if (chatOverride !== undefined) {
      if (parseHandle(chatOverride)?.kind !== "chat") {
        throw usageError("--chat takes a chat handle like c12");
      }
      if (chatRef !== null && chatRef !== chatOverride) {
        throw usageError(`URI ${raw} names chat ${chatRef}, not ${chatOverride}`);
      }
      chatRef = chatOverride;
    }
    if (chatRef === null) {
      throw usageError(
        `uploads belong to a chat: use .meridian/chats/<c-handle>/uploads/… or --chat <c-handle>`,
      );
    }
    mount = { kind: "uploads", chatRef };
  } else if (mount.kind === "scratch") {
    if (workOverride !== undefined) {
      const resolved = await resolveWork(session, projectId, workOverride);
      workId = resolved.id;
      mount = { kind: "scratch", owner: { kind: "work", workHandle: resolved.handle } };
    } else if (mount.owner?.kind === "work") {
      workId = (await resolveWork(session, projectId, mount.owner.workHandle)).id;
    } else if (mount.owner?.kind === "chat") {
      rootRef = mount.owner.chatRef;
    } else {
      throw usageError(
        "scratch belongs to a Work or a chat: use .meridian/works/<w-handle>/scratch/…, .meridian/chats/<c-handle>/scratch/… or --work <w-handle>",
      );
    }
  }
  const uri = formatAddress({ mount, path: parsed.path });
  const chatId = chatRef === null ? null : (await threadAtRef(session, projectId, chatRef)).id;
  const rootThreadId =
    rootRef === null ? null : (await threadAtRef(session, projectId, rootRef)).rootThreadId;
  return {
    scheme,
    mount,
    path,
    uri,
    workId,
    chatRef,
    chatId,
    rootThreadId,
    ...(spaceMount ? { spaceMount } : {}),
  };
}

export function requireWritableMount(target: ResolvedUri) {
  if (target.spaceMount?.mode === "read")
    throw new CliError("http_error", "mount_read_only", { httpStatus: 403 });
}

export async function resolveDocument(session: Session, projectId: string, target: ResolvedUri) {
  const address = await session.request(
    "GET",
    apiProjectDocumentAddressPath(
      target.spaceMount?.targetSpaceId ?? projectId,
      target.scheme,
      target.path,
      ownerOf(target),
    ),
    undefined,
    { decode: jsonResponse(documentAddressSchema) },
  );
  if (address.kind === "unavailable") {
    throw new CliError("not_found", `No live document at ${target.uri}`, {
      hint: `Create it with \`./mf doc put ${target.uri} --text "..."\`.`,
    });
  }
  if (target.spaceMount && !visibleMountedPath(address.document.entry.path.join("/")))
    throw new CliError("not_found", `No mounted path at ${target.uri}`);
  return address.document;
}

export async function resolveDocumentRoom(
  session: Session,
  projectId: string,
  target: ResolvedUri,
  draft?: string,
): Promise<{ room: DocumentRoom; filetype: string | null }> {
  if (!draft) {
    const { documentId, entry } = await resolveDocument(session, projectId, target);
    return {
      room: { kind: "live", documentId },
      filetype: "filetype" in entry ? entry.filetype : null,
    };
  }
  const trees = new Trees(session, projectId);
  try {
    const { list } = await trees.at(target);
    const { node } = lookupPath(list.replay({ draft }), target);
    if (node?.kind !== "document")
      throw new CliError("not_found", `No document at ${target.uri} in draft ${draft}`);
    return {
      room: list.onlyInDraft(node.id, draft)
        ? { kind: "live", documentId: node.id }
        : { kind: "fork", draftId: draft, documentId: node.id },
      filetype: node.filetype ?? null,
    };
  } finally {
    await trees.close();
  }
}

export const PROJECT_OPTION = {
  project: { type: "string" as const, description: "Project id, or `default` (default)" },
  work: { type: "string" as const, description: "Work for Scratch paths: its handle, such as w3" },
  chat: { type: "string" as const, description: "Chat handle for upload paths: c12" },
};
