import {
  makeAddress,
  mountMode,
  PERSONAL_SPACE_ALIAS,
  visibleMountedPath,
} from "@meridian/contracts/address";
import { agentsRootOf } from "@meridian/contracts/agents";
import { validateContextEntryPath } from "@meridian/contracts/context-entry-validation";
import {
  isProjectContextTreeScheme,
  type ProjectContextTreeScheme,
  sourceAddress,
} from "@meridian/contracts/protocol";
import { isSettingsSection, type SettingsSection } from "@/features/account/settings-sections";
import type { SpaceKeys } from "./space-keys";

export type ProjectDestination =
  | { kind: "chat-home" | "editor" }
  | { kind: "chat"; chatId: string }
  | { kind: "document"; scheme: ProjectContextTreeScheme; path: string; mountAlias?: string }
  | { kind: "trashed"; documentId: string };

export function canDraftContextDocument(document: {
  scheme: ProjectContextTreeScheme;
  path: string;
}) {
  return mountMode(sourceAddress(document.scheme, document.path)) === "draftable";
}

/** What a compared document is shown against: its package's original, or its last Save. */
export type CompareBase = "original" | "saved";

const isCompareBase = (value: string | null): value is CompareBase =>
  value === "original" || value === "saved";

export type ProjectAddress = {
  projectId: string;
  destination: ProjectDestination;
  owner?: ScratchOwnerKey;
  itemKey?: string;
  review?: true;
  compare?: CompareBase;
  changeId?: string;
  settings?: SettingsSection;
};
export type ParsedProjectAddress =
  | { kind: "valid"; address: ProjectAddress; href: string }
  | { kind: "invalid"; reason: string };
const RECOGNIZED_QUERY = new Set(["owner", "item", "review", "compare", "change", "settings"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value: string | undefined): string | null {
  const normalized = value?.toLowerCase();
  return normalized && UUID.test(normalized) ? normalized : null;
}

export type ScratchOwnerKey = `work:${string}` | `lineage:${string}`;

export function scratchOwnerKey(target: {
  workId: string;
  rootThreadId?: string;
}): ScratchOwnerKey {
  return target.rootThreadId ? `lineage:${target.rootThreadId}` : `work:${target.workId}`;
}

function parseScratchOwner(key: string): { kind: "work" | "lineage"; id: string } | null {
  const match = /^(work|lineage):([0-9a-f-]{36})$/i.exec(key);
  return match
    ? { kind: match[1] as "work" | "lineage", id: (match[2] as string).toLowerCase() }
    : null;
}

export function addressLineage(address: ProjectAddress): string | undefined {
  const owner = address.owner ? parseScratchOwner(address.owner) : null;
  return owner?.kind === "lineage" ? owner.id : undefined;
}

export function addressScratchWorkId(address: ProjectAddress): string | undefined {
  const owner = address.owner ? parseScratchOwner(address.owner) : null;
  return address.destination.kind === "document" &&
    address.destination.scheme === "scratch" &&
    owner?.kind === "work"
    ? owner.id
    : undefined;
}

export function withoutReview(address: ProjectAddress): ProjectAddress {
  return { ...address, review: undefined, compare: undefined, changeId: undefined };
}

export function withoutDraft(address: ProjectAddress): ProjectAddress {
  return { ...address, itemKey: undefined, review: undefined, changeId: undefined };
}

function parseDestination(parts: string[]): ProjectDestination | null {
  const [screen, ...rest] = parts;
  if (screen === undefined) return { kind: "chat-home" };
  if (screen === "chats") {
    if (rest.length === 0) return { kind: "chat-home" };
    if (rest.length === 1 && rest[0] === "recent") return { kind: "chat-home" };
    const chatId = rest.length === 1 ? uuid(rest[0]) : null;
    return chatId ? { kind: "chat", chatId } : null;
  }
  if (screen === "trash") {
    const documentId = rest.length === 1 ? uuid(rest[0]) : null;
    return documentId ? { kind: "trashed", documentId } : null;
  }
  if (screen !== "editor") return null;
  if (rest.length === 0) return { kind: "editor" };
  const [mount, ...segments] = rest;
  if (mount === "spaces") {
    const [alias, ...pathSegments] = segments;
    if (!alias || alias === "." || alias === ".." || pathSegments.length === 0) return null;
    const path = pathSegments.join("/");
    const validated = validateContextEntryPath(path, { allowRoot: false });
    if (!validated.ok || validated.value !== path) return null;
    return { kind: "document", scheme: "space", mountAlias: alias, path };
  }
  const scheme =
    mount === "manuscript" || mount === "kb" || mount === "agents" || mount === "unfiled"
      ? "space"
      : mount === "user"
        ? "home"
        : mount;
  if (!isProjectContextTreeScheme(scheme) || segments.length === 0) return null;
  const path = [
    ...(mount === "manuscript" || mount === "kb"
      ? [mount]
      : mount === "agents"
        ? [agentsRootOf("project").path]
        : mount === "unfiled"
          ? [".meridian", "unfiled"]
          : []),
    ...segments,
  ].join("/");
  const validated = validateContextEntryPath(path, { allowRoot: false });
  if (!validated.ok || validated.value !== path) return null;
  if (scheme === "home" && visibleMountedPath(path)) {
    return { kind: "document", scheme: "space", mountAlias: PERSONAL_SPACE_ALIAS, path };
  }
  return {
    kind: "document",
    scheme,
    path: scheme === "space" || scheme === "home" ? makeAddress({ kind: scheme }, path).path : path,
  };
}

/** Reads a `/spaces/<key>/…` URL; `keys` turns the key into the Space's id, which a slug can't show. */
export function parseProjectAddress(
  pathname: string,
  rawSearch: string,
  keys: SpaceKeys,
): ParsedProjectAddress {
  let parts: string[];
  try {
    if (!pathname.startsWith("/") || /%2f|%5c/i.test(pathname) || pathname.includes("\\"))
      return { kind: "invalid", reason: "separator" };
    const canonicalPath = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
    parts = canonicalPath.slice(1).split("/").map(decodeURIComponent);
    // URLSearchParams otherwise silently repairs malformed percent escapes and UTF-8.
    for (const part of rawSearch.replace(/^\?/, "").split(/[&=]/))
      decodeURIComponent(part.replace(/\+/g, " "));
  } catch {
    return { kind: "invalid", reason: "encoding" };
  }
  const projectId = parts[1] ? keys.idOf(parts[1]) : null;
  if ((parts[0] !== "spaces" && parts[0] !== "p") || !projectId || parts.some((part) => !part))
    return { kind: "invalid", reason: "path" };
  const destination = parseDestination(parts.slice(2));
  if (!destination) return { kind: "invalid", reason: "destination" };
  const query = new URLSearchParams(rawSearch);
  for (const key of RECOGNIZED_QUERY) {
    if (query.getAll(key).length > 1) return { kind: "invalid", reason: `duplicate:${key}` };
  }
  const document = destination.kind === "document";
  const itemKey =
    document && canDraftContextDocument(destination) ? query.get("item") || undefined : undefined;
  const review = itemKey && query.get("review") ? true : undefined;
  const compareParam = query.get("compare");
  const compare = document && isCompareBase(compareParam) ? compareParam : undefined;
  const changeId = review || compare ? query.get("change") || undefined : undefined;
  const ownerParam = query.get("owner");
  const parsedOwner = ownerParam === null ? null : parseScratchOwner(ownerParam);
  const needsOwner = document && destination.scheme === "scratch";
  if (needsOwner && !parsedOwner) return { kind: "invalid", reason: "owner" };
  const owner: ScratchOwnerKey | undefined =
    needsOwner && parsedOwner ? `${parsedOwner.kind}:${parsedOwner.id}` : undefined;
  const settings = query.get("settings");
  const address: ProjectAddress = {
    projectId,
    destination,
    ...(owner ? { owner } : {}),
    ...(itemKey ? { itemKey } : {}),
    ...(review ? { review } : {}),
    ...(compare ? { compare } : {}),
    ...(changeId ? { changeId } : {}),
    ...(isSettingsSection(settings) ? { settings } : {}),
  };
  return { kind: "valid", address, href: projectAddressHref(address, keys) };
}

export function projectAddressHref(
  address: ProjectAddress,
  keys: Pick<SpaceKeys, "keyOf">,
): string {
  const parts = ["spaces", keys.keyOf(address.projectId)].map(encodeURIComponent);
  const push = (...segments: string[]) => parts.push(...segments.map(encodeURIComponent));
  const d = address.destination;
  switch (d.kind) {
    case "chat-home":
      push("chats");
      break;
    case "chat":
      push("chats", d.chatId);
      break;
    case "editor":
      push("editor");
      break;
    case "document":
      if (d.mountAlias)
        push("editor", "spaces", d.mountAlias, ...(d.path ? d.path.split("/") : []));
      else push("editor", d.scheme, ...(d.path ? d.path.split("/") : []));
      break;
    case "trashed":
      push("trash", d.documentId);
      break;
  }
  const query = new URLSearchParams();
  if (d.kind === "document") {
    if (address.owner) query.set("owner", address.owner);
    if (address.itemKey && canDraftContextDocument(d)) {
      query.set("item", address.itemKey);
      if (address.review) {
        query.set("review", "live");
        if (address.changeId) query.set("change", address.changeId);
      }
    }
    if (address.compare) {
      query.set("compare", address.compare);
      if (address.changeId) query.set("change", address.changeId);
    }
  }
  if (address.settings) query.set("settings", address.settings);
  const search = query.toString();
  const path = parts.join("/");
  return `/${path}${search ? `?${search}` : ""}`;
}
