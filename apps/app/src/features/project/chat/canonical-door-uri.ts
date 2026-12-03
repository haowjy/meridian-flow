import { formatAddress, type ScratchOwner } from "@meridian/contracts/address";
import { decodeWorkHandle, parseHandle } from "@meridian/contracts/handles";
import { type ProjectContextTreeScheme, sourceAddress } from "@meridian/contracts/protocol";

export function canonicalDoorUri(
  target: {
    scheme: ProjectContextTreeScheme;
    mountAlias?: string;
    path: string;
    workId: string | null;
    rootThreadId?: string;
  },
  handles: {
    ownerRef?: string | null;
    workHandle?: string | null;
  },
): string | null {
  const address = sourceAddress(
    target.scheme,
    target.path,
    target.scheme === "space" && target.mountAlias
      ? { kind: "mount", alias: target.mountAlias }
      : undefined,
  );
  if (address.mount.kind === "uploads") return null;
  if (address.mount.kind !== "scratch") return address.normalized;
  let owner: ScratchOwner;
  if (target.rootThreadId) {
    const ref = handles.ownerRef;
    if (!ref || parseHandle(ref)?.kind !== "chat") return null;
    owner = { kind: "chat", chatRef: ref };
  } else {
    const workHandle = handles.workHandle && decodeWorkHandle(handles.workHandle);
    if (!workHandle) return null;
    owner = { kind: "work", workHandle };
  }
  return formatAddress({ mount: { kind: "scratch", owner }, path: address.path });
}
