import { parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { TreeLocation } from "./tree-address";

export type ContextRouteTarget = TreeLocation & {
  workId: string | null;
  rootThreadId?: string;
};

export type ActiveWorkHandle = { id: string; handle: string | null };

export type ChatLineages = {
  own: string | null;
  idForRef(rootThreadRef: string): string | null;
};

export type ChatUploadOwners = {
  own: string | null;
  idForRef(chatRef: string): string | null;
};

export function chatIdForUploadsUri(uri: string, chats: ChatUploadOwners): string | null {
  const mount = parseToolAddress(uri)?.mount;
  if (mount?.kind !== "uploads") return null;
  return mount.chatRef ? chats.idForRef(mount.chatRef) : chats.own;
}

export function contextRouteTargetFromUri(
  uri: string,
  activeWork: ActiveWorkHandle,
  availableWorks: readonly ActiveWorkHandle[],
  noWorkId: string,
  lineages?: ChatLineages,
): ContextRouteTarget | null {
  const address = parseToolAddress(uri);
  if (!address || address.mount.kind === "uploads") return null;
  const location = sourcePathOf(address);
  if (!location) return null;
  const target = { ...location, path: `/${location.path}`, workId: null };
  if (address.mount.kind !== "scratch") return target;

  const { owner } = address.mount;
  const inLineage = (rootThreadId: string | null | undefined) =>
    rootThreadId ? { ...target, rootThreadId } : null;
  if (owner?.kind === "chat") return inLineage(lineages?.idForRef(owner.chatRef));
  if (!owner)
    return activeWork.id === noWorkId
      ? inLineage(lineages?.own)
      : { ...target, workId: activeWork.id };
  const qualified = availableWorks.find(({ handle }) => handle === owner.workHandle);
  return qualified ? { ...target, workId: qualified.id } : null;
}

export function canOpenContextUri(
  uri: string,
  activeWork: ActiveWorkHandle,
  availableWorks: readonly ActiveWorkHandle[],
  noWorkId: string,
  lineages?: ChatLineages,
): boolean {
  return contextRouteTargetFromUri(uri, activeWork, availableWorks, noWorkId, lineages) !== null;
}
