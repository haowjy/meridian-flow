import {
  type Address,
  type AddressParts,
  formatAddress,
  parseToolAddress,
} from "@meridian/contracts/address";
import {
  isProjectContextTreeScheme,
  type ProjectContextTreeScheme,
  sourceAddress,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import type { ContextError } from "../ports/context-port.js";

export function ownerPathHint(kind: "works" | "chats"): string {
  return `Use ls .meridian/${kind}/ to find the ${kind === "works" ? "Work" : "chat"} handle.`;
}

export function invalidAddress(uri: string, address: Address | null): ContextError {
  if (address) {
    const [root, kind, , folder] = address.path.split("/");
    return {
      code: "not_found",
      uri: address.normalized,
      ...(root === ".meridian" && (kind === "works" || kind === "chats")
        ? { message: ownerPathHint(folder === "uploads" ? "chats" : kind) }
        : {}),
    };
  }
  const owner = /^(scratch|uploads):\/+@([^/]*)/i.exec(uri.trim());
  if (owner) {
    const kind =
      owner[1]?.toLowerCase() === "uploads" || owner[2]?.startsWith("c") ? "chats" : "works";
    return { code: "not_found", uri, message: ownerPathHint(kind) };
  }
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(uri.trim())?.[1];
  return {
    code: "invalid_uri",
    uri,
    reason: "Invalid file path.",
    ...(scheme && !isProjectContextTreeScheme(scheme.toLowerCase())
      ? { unknownScheme: scheme }
      : {}),
  };
}

export function sourceRootOf({ mount }: AddressParts, scheme: ProjectContextTreeScheme): string {
  return mount.kind === "space"
    ? sourceAddress(scheme, "").normalized
    : formatAddress({ mount, path: "" });
}

export function contextAreaOf(uri: string): string {
  const address = parseToolAddress(uri);
  const source = address && sourcePathOf(address);
  return address && source ? sourceRootOf(address, source.scheme) : uri;
}
