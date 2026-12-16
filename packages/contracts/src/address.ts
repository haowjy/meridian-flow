import { AGENTS_ROOT, canonicalAgentsPath, LEGACY_AGENTS_ROOT } from "./agents/location.js";
import { decodeWorkHandle, parseHandle, type WorkHandle } from "./handles.js";
import { readSegment } from "./protocol/entry-segment.js";

export type ScratchOwner =
  | { kind: "work"; workHandle: WorkHandle }
  | { kind: "chat"; chatRef: string };

export type Mount =
  | { kind: "space" }
  | { kind: "home" }
  | { kind: "mount"; alias: string }
  | { kind: "scratch"; owner?: ScratchOwner }
  | { kind: "uploads"; chatRef?: string };

export interface Address {
  mount: Mount;
  path: string;
  normalized: string;
}

export type AddressParts = Pick<Address, "mount" | "path">;

export type MountMode = "read" | "edit" | "draftable";

/** Where documents made without a place live; writers see it as its own area, not a hidden folder. */
export const UNFILED_ROOT = ".meridian/unfiled";
/** Where dropped and imported embedded assets live; hidden from the Files tree. */
export const ASSETS_ROOT = ".meridian/assets";
/** Where original files kept beside converted documents (e.g. `.docx`) live; hidden from the Files tree. */
export const ORIGINALS_ROOT = ".meridian/originals";

const SPACE_PREFIXES = {
  manuscript: "manuscript",
  kb: "kb",
  agents: AGENTS_ROOT,
  unfiled: UNFILED_ROOT,
} as const;

type LegacySpaceArea = keyof typeof SPACE_PREFIXES;

function spaceAddress(area: LegacySpaceArea, path: string): Address {
  return makeAddress(
    { kind: "space" },
    path ? `${SPACE_PREFIXES[area]}/${path}` : SPACE_PREFIXES[area],
  );
}

export function isAddressRoot({ path }: AddressParts): boolean {
  return path === "";
}

const MOUNT_MODES = {
  space: "draftable",
  home: "edit",
  scratch: "edit",
  uploads: "read",
  mount: "read",
} as const satisfies Record<Mount["kind"], MountMode>;

/** Access boundary for mount-relative paths, not a display filter. */
export function visibleMountedPath(path: string): boolean {
  const top = readSegment(path.split("/", 1)[0] ?? "").name;
  return !isHomeFolder(top);
}

function hiddenName(name: string): boolean {
  return name.startsWith(".") && name !== "." && name !== "..";
}

export function hiddenEntry(path: string): boolean {
  return path.split("/").some((segment) => hiddenName(readSegment(segment).name));
}

export const COMMENT_FOLDER = ".comments";

export function isReservedCommentPath(path: string): boolean {
  return classifyDocumentKind(path) === "comment";
}

/** Comments take precedence when an entry sits under both reserved folders. */
export function classifyDocumentKind(resolvedPath: string): "comment" | "note" | "document" {
  let note = false;
  for (const segment of resolvedPath.split("/")) {
    const { name } = readSegment(segment);
    if (name === COMMENT_FOLDER) return "comment";
    if (name === ".context") note = true;
  }
  return note ? "note" : "document";
}

export type TreeEntryKind = "normal" | "hidden" | "comment" | "note";

/** `note` follows `searchableProsePath`, so `.mars/x/.context/y.md` stays `hidden`. */
export function classifyTreeEntry(path: string): TreeEntryKind {
  if (classifyDocumentKind(path) === "comment") return "comment";
  if (!hiddenEntry(path)) return "normal";
  return searchableProsePath(path) ? "note" : "hidden";
}

/** A note counts only when `.context` is its sole hidden folder, so notes inside dot folders such as `.mars/` stay out. */
export function searchableProsePath(path: string): boolean {
  return path.split("/").every((segment) => {
    const { name } = readSegment(segment);
    return !hiddenName(name) || name === ".context";
  });
}

export const PERSONAL_SPACE_ALIAS = "me";

function isHomeFolder(top: string): boolean {
  return top === ".meridian" || top === AGENTS_ROOT || top === LEGACY_AGENTS_ROOT;
}

function homePath(parts: string[], legacyUser = false): Address {
  const [top, alias = "", ...rest] = parts;
  if (!legacyUser && top === "spaces") return makeAddress({ kind: "mount", alias }, rest.join("/"));
  return makeAddress(
    (!legacyUser && top === undefined) || isHomeFolder(readSegment(top ?? "").name)
      ? { kind: "home" }
      : { kind: "mount", alias: PERSONAL_SPACE_ALIAS },
    parts.join("/"),
  );
}

export function mountMode({ mount, path }: AddressParts): MountMode {
  const root = readSegment(path.split("/", 1)[0] ?? "").name;
  if (mount.kind === "space" && canonicalAgentsPath(root) === AGENTS_ROOT) return "edit";
  return MOUNT_MODES[mount.kind];
}

export function sameMount(a: Mount, b: Mount): boolean {
  if (a.kind === "mount") return b.kind === "mount" && a.alias === b.alias;
  if (a.kind === "uploads") return b.kind === "uploads" && a.chatRef === b.chatRef;
  if (a.kind !== "scratch") return a.kind === b.kind;
  if (b.kind !== "scratch") return false;
  const left = a.owner;
  const right = b.owner;
  if (!left) return !right;
  return left.kind === "work"
    ? right?.kind === "work" && left.workHandle === right.workHandle
    : right?.kind === "chat" && left.chatRef === right.chatRef;
}

const LEGACY_PREFIX = /^(manuscript|kb|agents|unfiled|user|scratch|uploads):\/+/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const SCHEME_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

function isChatRef(value: string): boolean {
  return parseHandle(value)?.kind === "chat";
}

function scratchOwner(ref: string): ScratchOwner | null {
  const workHandle = decodeWorkHandle(ref);
  if (workHandle) return { kind: "work", workHandle };
  return isChatRef(ref) ? { kind: "chat", chatRef: ref } : null;
}

function segments(path: string): string[] {
  return path.split("/").filter((part) => part !== "" && part !== ".");
}

export function makeAddress(mount: Mount, path: string): Address {
  const canonical =
    mount.kind === "space" || mount.kind === "home" ? canonicalAgentsPath(path) : path;
  return { mount, path: canonical, normalized: formatAddress({ mount, path: canonical }) };
}

function readLegacy(scheme: string, parts: string[]): Address | null {
  switch (scheme) {
    case "manuscript":
    case "kb":
    case "agents":
    case "unfiled":
      return spaceAddress(scheme, parts.join("/"));
    case "user":
      return homePath(parts, true);
    case "scratch":
    case "uploads": {
      const first = parts[0];
      if (!first?.startsWith("@")) return makeAddress({ kind: scheme }, parts.join("/"));
      const ref = first.slice(1);
      const path = parts.slice(1).join("/");
      if (scheme === "uploads") {
        return isChatRef(ref) ? makeAddress({ kind: "uploads", chatRef: ref }, path) : null;
      }
      const owner = scratchOwner(ref);
      return owner ? makeAddress({ kind: "scratch", owner }, path) : null;
    }
    default:
      return null;
  }
}

function readSpacePath(parts: string[]): Address {
  const [top, scope, ref, folder] = parts;
  if (top === ".meridian") {
    if (scope === "scratch" || scope === "uploads") {
      return makeAddress({ kind: scope }, parts.slice(2).join("/"));
    }
    if (scope === "works" && ref && folder === "scratch") {
      const workHandle = decodeWorkHandle(ref);
      if (workHandle) {
        return makeAddress(
          { kind: "scratch", owner: { kind: "work", workHandle } },
          parts.slice(4).join("/"),
        );
      }
    }
    if (scope === "chats" && ref && isChatRef(ref)) {
      const path = parts.slice(4).join("/");
      if (folder === "scratch")
        return makeAddress({ kind: "scratch", owner: { kind: "chat", chatRef: ref } }, path);
      if (folder === "uploads") return makeAddress({ kind: "uploads", chatRef: ref }, path);
    }
  }
  return makeAddress({ kind: "space" }, parts.join("/"));
}

function readAbsolute(path: string): Address | null {
  const legacy = LEGACY_PREFIX.exec(path);
  const parts = segments(legacy ? path.slice(legacy[0].length) : path);
  if (parts.includes("..")) return null;
  if (legacy?.[1]) return readLegacy(legacy[1].toLowerCase(), parts);
  if (SCHEME_URL.test(path)) return null;
  const rooted = path.startsWith("/");
  if (rooted && /^\/+spaces(?:\/|$)/.test(path)) {
    const [, alias = "", ...rest] = parts;
    return makeAddress({ kind: "mount", alias }, rest.join("/"));
  }
  return !rooted && parts[0] === "~" ? homePath(parts.slice(1)) : readSpacePath(parts);
}

export function parseToolAddress(raw: string): Address | null {
  const path = raw.trim();
  return path ? readAbsolute(path) : null;
}

function decodeHrefPath(raw: string): string | null {
  try {
    const parts = raw.split("/").map((part) => decodeURIComponent(part));
    return parts.some((part) => part.includes("/")) ? null : parts.join("/");
  } catch {
    return null;
  }
}

export function resolveHref(href: string, holder: Address | null): Address | null {
  const path = decodeHrefPath(href.split(/[?#]/, 1)[0] ?? "");
  if (!path || path.startsWith("//")) return null;
  const trimmedStart = path.trimStart();
  if (SCHEME.test(trimmedStart))
    return LEGACY_PREFIX.test(trimmedStart) ? readAbsolute(trimmedStart) : null;
  if (/^\/(?:spaces(?:\/|$)|\.\/)/.test(path)) return readAbsolute(path);
  if (path.startsWith("/") && holder?.mount.kind === "mount") {
    if (/^\/\.(?:meridian|mars|agents)(?:\/|$)/.test(path)) return readAbsolute(path);
    const parts = segments(path);
    return parts.includes("..") ? null : makeAddress(holder.mount, parts.join("/"));
  }
  if (path.startsWith("/") && holder?.mount.kind === "home") return readAbsolute(`~${path}`);
  if (path.startsWith("/") || path === "~" || path.startsWith("~/")) return readAbsolute(path);
  if (holder?.mount.kind === "home" && !path.startsWith("./") && !path.startsWith("../"))
    return readAbsolute(path);
  // Models drop the leading "/" on system paths; no folder beside a document is named .meridian.
  if (path === ".meridian" || path.startsWith(".meridian/")) return readAbsolute(`/${path}`);
  if (!holder) return null;

  const parts = holder.path ? holder.path.split("/") : [];
  if (parts.length > 0) parts.pop();
  for (const part of segments(path)) {
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  if (holder.mount.kind === "space") return readSpacePath(parts);
  if (holder.mount.kind === "home") return homePath(parts);
  return makeAddress(holder.mount, parts.join("/"));
}

export function formatAddress({ mount, path }: AddressParts): string {
  switch (mount.kind) {
    case "space":
      return path;
    case "mount":
      return ["~/spaces", mount.alias, path].filter(Boolean).join("/");
    case "home":
      return `~/${path}`;
    case "scratch": {
      const owner = mount.owner;
      const parent = !owner
        ? ".meridian"
        : owner.kind === "work"
          ? `.meridian/works/${owner.workHandle}`
          : `.meridian/chats/${owner.chatRef}`;
      return [parent, "scratch", path].filter(Boolean).join("/");
    }
    case "uploads": {
      const parent = mount.chatRef ? `.meridian/chats/${mount.chatRef}` : ".meridian";
      return [parent, "uploads", path].filter(Boolean).join("/");
    }
  }
}

export function spellHref(holder: Address | null, target: Address): string {
  const from = holder?.path.split("/") ?? [];
  const to = target.path.split("/");
  let path: string;
  if (
    holder?.path &&
    target.path &&
    sameMount(holder.mount, target.mount) &&
    (from[0] === to[0] || (from.length === 1 && to.length === 1))
  ) {
    from.pop();
    let shared = 0;
    while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
    path = [...from.slice(shared).map(() => ".."), ...to.slice(shared)].join("/");
    if (
      (holder.mount.kind === "home" && !path.startsWith("../")) ||
      SCHEME.test(path.trimStart()) ||
      /^(?:~|\.meridian)(?:\/|$)/.test(path)
    )
      path = `./${path}`;
  } else {
    path = formatAddress(target);
    if (
      holder?.mount.kind !== "home" &&
      target.mount.kind !== "home" &&
      target.mount.kind !== "mount"
    )
      path = holder?.mount.kind === "mount" ? `/./${path}` : `/${path}`;
  }
  if (target.mount.kind === "space" && /^\/spaces(?:\/|$)/.test(path)) path = `/./${target.path}`;
  return path.replace(/%/g, "%25").replace(/#/g, "%23").replace(/\?/g, "%3F");
}
