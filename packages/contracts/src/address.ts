import { decodeWorkHandle, parseHandle, type WorkHandle } from "./handles.js";

export type ScratchOwner =
  | { kind: "work"; workHandle: WorkHandle }
  | { kind: "chat"; chatRef: string };

export type Mount =
  | { kind: "space" }
  | { kind: "home" }
  | { kind: "scratch"; owner?: ScratchOwner }
  | { kind: "uploads"; chatRef?: string };

export interface Address {
  mount: Mount;
  path: string;
  normalized: string;
}

export type AddressParts = Pick<Address, "mount" | "path">;

export type MountMode = "read" | "edit" | "draftable";

const SPACE_PREFIXES = {
  manuscript: "manuscript",
  kb: "kb",
  agents: ".agents",
  unfiled: ".meridian/unfiled",
} as const;

type LegacySpaceArea = keyof typeof SPACE_PREFIXES;

const LEGACY_SPACE_AREAS = Object.keys(SPACE_PREFIXES) as LegacySpaceArea[];

export function spaceAreaOf(path: string): { area: LegacySpaceArea; rest: string } | null {
  for (const area of LEGACY_SPACE_AREAS) {
    const prefix = SPACE_PREFIXES[area];
    if (path === prefix) return { area, rest: "" };
    if (path.startsWith(`${prefix}/`)) return { area, rest: path.slice(prefix.length + 1) };
  }
  return null;
}

export function spaceAddress(area: LegacySpaceArea, path: string): Address {
  return makeAddress(
    { kind: "space" },
    path ? `${SPACE_PREFIXES[area]}/${path}` : SPACE_PREFIXES[area],
  );
}

export function isAddressRoot({ mount, path }: AddressParts): boolean {
  return (
    path === "" ||
    (mount.kind === "space" && LEGACY_SPACE_AREAS.some((area) => SPACE_PREFIXES[area] === path))
  );
}

const MOUNT_MODES = {
  space: "draftable",
  home: "edit",
  scratch: "edit",
  uploads: "read",
} as const satisfies Record<Mount["kind"], MountMode>;

export function mountMode(mount: Mount): MountMode {
  return MOUNT_MODES[mount.kind];
}

export function sameMount(a: Mount, b: Mount): boolean {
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

function ownerRef(owner: ScratchOwner): string {
  return owner.kind === "work" ? owner.workHandle : owner.chatRef;
}

function segments(path: string): string[] {
  return path.split("/").filter((part) => part !== "" && part !== ".");
}

export function makeAddress(mount: Mount, path: string): Address {
  return { mount, path, normalized: formatAddress({ mount, path }) };
}

function readLegacy(scheme: string, parts: string[]): Address | null {
  switch (scheme) {
    case "manuscript":
    case "kb":
    case "agents":
    case "unfiled":
      return spaceAddress(scheme, parts.join("/"));
    case "user":
      return makeAddress({ kind: "home" }, parts.join("/"));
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

function isExplicitSpaceRoot(top: string | undefined): boolean {
  return top === "manuscript" || top === "kb" || top === ".agents" || top === ".meridian";
}

function readSpacePath(parts: string[], bareFallback = false): Address {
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
  } else if (bareFallback && !isExplicitSpaceRoot(top)) {
    return makeAddress({ kind: "space" }, ["manuscript", ...parts].join("/"));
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
  return !rooted && parts[0] === "~"
    ? makeAddress({ kind: "home" }, parts.slice(1).join("/"))
    : readSpacePath(parts, !rooted);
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
  if (path.startsWith("/") || path === "~" || path.startsWith("~/")) return readAbsolute(path);
  // Models drop the leading "/" on system paths; no folder beside a document is named .meridian.
  if (path === ".meridian" || path.startsWith(".meridian/")) return readAbsolute(`/${path}`);
  if (!holder?.path) return null;

  const parts = holder.path.split("/");
  parts.pop();
  for (const part of segments(path)) {
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return holder.mount.kind === "space"
    ? readSpacePath(parts)
    : makeAddress(holder.mount, parts.join("/"));
}

function formatPlainAddress({ mount, path }: AddressParts): string {
  switch (mount.kind) {
    case "space":
      return isExplicitSpaceRoot(path.split("/", 1)[0]) ? path : `/${path}`;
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

export function formatAddress(target: AddressParts, options?: { model: true }): string {
  const { mount, path } = target;
  if (
    options?.model &&
    ((mount.kind === "space" && (path === ".agents" || path.startsWith(".agents/"))) ||
      (mount.kind === "home" && (path === ".agents" || path.startsWith(".agents/"))))
  )
    return formatPlainAddress(target) + (mount.kind === "space" && path === ".agents" ? "/" : "");
  // Legacy owned schemes would read a contextual path's leading @ as an owner token.
  if (
    path.startsWith("@") &&
    ((mount.kind === "scratch" && !mount.owner) || (mount.kind === "uploads" && !mount.chatRef))
  ) {
    return `/${formatPlainAddress(target)}`;
  }
  switch (mount.kind) {
    case "space": {
      const area = spaceAreaOf(path);
      // Space paths outside the legacy areas have no scheme spelling.
      return area ? `${area.area}://${area.rest}` : `/${path}`;
    }
    case "home":
      return `user://${path}`;
    case "scratch":
      return `scratch://${mount.owner ? `@${ownerRef(mount.owner)}/` : ""}${path}`;
    case "uploads":
      return `uploads://${mount.chatRef ? `@${mount.chatRef}/` : ""}${path}`;
  }
}

export function spellHref(
  holder: Address | null,
  target: Address,
  options?: { legacy: true },
): string {
  const from = holder?.path.split("/") ?? [];
  const to = target.path.split("/");
  let path: string;
  if (
    holder?.path &&
    target.path &&
    sameMount(holder.mount, target.mount) &&
    (from[0] === to[0] || (options?.legacy && target.mount.kind !== "space"))
  ) {
    from.pop();
    let shared = 0;
    while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
    path = [...from.slice(shared).map(() => ".."), ...to.slice(shared)].join("/");
    if (SCHEME.test(path.trimStart()) || path === "~" || path.startsWith("~/")) path = `./${path}`;
  } else if (options?.legacy) {
    path = formatAddress(target);
  } else {
    path = formatPlainAddress(target);
    if (!path.startsWith("/") && target.mount.kind !== "home") path = `/${path}`;
  }
  return path.replace(/%/g, "%25").replace(/#/g, "%23").replace(/\?/g, "%3F");
}

export function formatModelPath(raw: string): string {
  const address = parseToolAddress(raw);
  if (!address || address.normalized.replace(/\/$/, "") !== raw.replace(/\/$/, "")) return raw;
  const formatted = formatAddress(address, { model: true });
  return raw.endsWith("/") && !formatted.endsWith("/") ? `${formatted}/` : formatted;
}

export function appendAddressPath(base: string, rest: string): string {
  const address = parseToolAddress(base);
  if (!address) throw new RangeError(`Not an address: ${base}`);
  return formatAddress({ ...address, path: [address.path, rest].filter(Boolean).join("/") });
}
