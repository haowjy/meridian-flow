import {
  type Address,
  type AddressParts,
  type Mount,
  makeAddress,
  spaceAddress,
  spaceAreaOf,
} from "../address.js";
import { decodeWorkHandle } from "../handles.js";
import type { ResolvedWorkAuthority } from "../works/index.js";
import { PROJECT_CONTEXT_TREE_SCHEMES, type ProjectContextTreeScheme } from "./http-types.js";

export type SourceOwnerHandle =
  | { kind: "contextual" }
  | { kind: "lineage"; rootThreadRef: string }
  | { kind: "chat"; chatRef: string }
  | ResolvedWorkAuthority;

export function sourceAddress(
  scheme: ProjectContextTreeScheme,
  path: string,
  authority: SourceOwnerHandle = { kind: "contextual" },
): Address {
  const normalized = path
    .split("/")
    .filter((part) => part && part !== ".")
    .join("/");
  if (normalized.split("/").includes("..")) throw new RangeError("Source path contains ..");
  if (scheme === "scratch") {
    if (!("kind" in authority)) {
      const workHandle = decodeWorkHandle(authority.workHandle);
      if (!workHandle) throw new RangeError("No Work has no address");
      return makeAddress({ kind: "scratch", owner: { kind: "work", workHandle } }, normalized);
    }
    if (authority.kind === "lineage")
      return makeAddress(
        { kind: "scratch", owner: { kind: "chat", chatRef: authority.rootThreadRef } },
        normalized,
      );
  }
  if (scheme === "uploads" && "kind" in authority && authority.kind === "chat")
    return makeAddress({ kind: "uploads", chatRef: authority.chatRef }, normalized);
  if (!("kind" in authority) || authority.kind !== "contextual")
    throw new RangeError("Owner does not match source");
  return scheme === "user" || isOwnedSource(scheme)
    ? makeAddress(sourceMount(scheme), normalized)
    : spaceAddress(scheme, normalized);
}

export function sourceMount(scheme: ProjectContextTreeScheme): Mount {
  if (scheme === "user") return { kind: "home" };
  return isOwnedSource(scheme) ? { kind: scheme } : { kind: "space" };
}

export function sourcePathOf({
  mount,
  path,
}: AddressParts): { scheme: ProjectContextTreeScheme; path: string } | null {
  switch (mount.kind) {
    case "space": {
      const area = spaceAreaOf(path);
      return area ? { scheme: area.area, path: area.rest } : null;
    }
    case "home":
      return { scheme: "user", path };
    default:
      return { scheme: mount.kind, path };
  }
}

export function isOwnedSource(scheme: ProjectContextTreeScheme): scheme is "scratch" | "uploads" {
  return scheme === "scratch" || scheme === "uploads";
}

export function isUnownedSource(
  scheme: ProjectContextTreeScheme,
): scheme is Exclude<ProjectContextTreeScheme, "scratch" | "uploads"> {
  return !isOwnedSource(scheme);
}

export const UNOWNED_SOURCE_SCHEMES = PROJECT_CONTEXT_TREE_SCHEMES.filter(isUnownedSource);
