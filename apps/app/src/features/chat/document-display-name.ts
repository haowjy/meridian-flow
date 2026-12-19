import { t } from "@lingui/core/macro";
import { addressTitle, documentTitleAt, splitDocumentHrefSuffix } from "@meridian/contracts";
import {
  type Address,
  parseToolAddress,
  type ScratchOwner,
  sameMount,
} from "@meridian/contracts/address";
import { AGENTS_ROOT } from "@meridian/contracts/agents";
import {
  type ProjectContextTreeScheme,
  readSegment,
  sourceAddress,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import { humanizeSkillSlug, skillFile } from "@meridian/thread-client";
import { areaOf, mountLabel, schemeLabel } from "@/features/project/context/context-schemes";

type DisplayOwner = ScratchOwner | { kind: "lineage"; rootThreadRef: string };

export type OwnerNames = (
  owner: DisplayOwner | { kind: "work-id"; workId: string } | { kind: "mount"; alias: string },
) => string | null;

function mountDisplayLabel(alias: string, names: OwnerNames): string {
  return names({ kind: "mount", alias }) ?? mountLabel(alias) ?? alias;
}

export const noOwnerNames: OwnerNames = () => null;

export type DisplayLocation = {
  scheme: ProjectContextTreeScheme | null;
  path: string;
  mount?: Address["mount"];
  owner?: DisplayOwner;
};

function parseContextLocation(uriOrPath: string): DisplayLocation {
  const { path } = splitDocumentHrefSuffix(uriOrPath);
  const parsed = parseToolAddress(path);
  if (parsed?.mount.kind === "mount")
    return { scheme: "space", path: parsed.path, mount: parsed.mount };
  const location = parsed && sourcePathOf(parsed);
  if (!location || !parsed) return { scheme: null, path: parsed?.path ?? path };
  const { mount } = parsed;
  const owner =
    mount.kind === "scratch"
      ? mount.owner?.kind === "chat"
        ? { kind: "lineage" as const, rootThreadRef: mount.owner.chatRef }
        : mount.owner
      : mount.kind === "uploads" && mount.chatRef
        ? { kind: "chat" as const, chatRef: mount.chatRef }
        : undefined;
  return { ...location, owner, mount };
}

function inArea(
  scheme: ProjectContextTreeScheme,
  owner: DisplayOwner | null | undefined,
  names: OwnerNames,
  path: string,
) {
  const name = owner ? names(owner) : null;
  if (name && scheme === "scratch") return `${t`Scratch for ${name}`}/${path}`;
  if (name && scheme === "uploads") return `${t`Uploads for ${name}`}/${path}`;
  const { area, rest } = areaOf(scheme, path);
  return `${area}/${rest}`;
}

export const folderOf = (path: string) => {
  const trimmed = path.replace(/^\/+/, "");
  return trimmed.slice(0, trimmed.lastIndexOf("/") + 1);
};

export function locationDisplayName(location: DisplayLocation | null | undefined): string {
  if (!location) return t`Untitled document`;
  const address = location.mount
    ? { mount: location.mount, path: location.path }
    : location.scheme
      ? sourceAddress(location.scheme, location.path)
      : null;
  return (address ? documentTitleAt(address) : addressTitle(location.path)) ?? t`Untitled document`;
}

export function documentDisplayName(uriOrPath: string): string {
  const skillFileName = skillFileDisplayName(uriOrPath);
  if (skillFileName) return skillFileName;
  const { path } = splitDocumentHrefSuffix(uriOrPath);
  return addressTitle(path) ?? t`Untitled document`;
}

function skillFileDisplayName(uriOrPath: string): string | null {
  const file = skillFile(uriOrPath);
  if (!file) return null;
  const name =
    documentTitleAt({
      mount: { kind: "space" },
      path: `${AGENTS_ROOT}/skills/${file.skill}/${file.path}`,
    }) ?? file.path;
  const skill = humanizeSkillSlug(file.skill);
  return t`${name} (${skill})`;
}

export function describeModelMove(from: string, to: string, names?: OwnerNames) {
  return describeMove(
    parseContextLocation(from),
    parseContextLocation(to),
    documentDisplayName(to),
    names,
  );
}

function describeMove(
  source: DisplayLocation,
  destination: DisplayLocation,
  name = locationDisplayName(destination),
  names: OwnerNames = noOwnerNames,
): { kind: "rename" | "move" | "reorder"; place: string } {
  const path = `${folderOf(destination.path)}${name}`;
  const mounted =
    destination.mount?.kind === "mount"
      ? `${mountDisplayLabel(destination.mount.alias, names)}/${path}`
      : null;
  const otherArea =
    destination.scheme !== null &&
    (source.scheme !== destination.scheme ||
      (source.mount && destination.mount && !sameMount(source.mount, destination.mount)));
  if (otherArea && destination.scheme)
    return {
      kind: "move",
      place: mounted ?? inArea(destination.scheme, destination.owner, names, path),
    };
  if (folderOf(source.path) !== folderOf(destination.path))
    return { kind: "move", place: mounted ?? path };
  return source.path === destination.path
    ? { kind: "reorder", place: mounted ?? name }
    : { kind: "rename", place: mounted ?? name };
}

export function writeDestinationName(
  uri: string,
  names: OwnerNames,
  currentWorkHandle: string | undefined,
  includeFolder = false,
): string {
  const { scheme, owner, path, mount } = parseContextLocation(uri);
  const name = uri.endsWith("/") ? folderDisplayName(uri) : documentDisplayName(uri);
  const fullPath = `${folderOf(path.replace(/\/+$/, ""))}${name}`;
  if (mount?.kind === "mount") return `${mountDisplayLabel(mount.alias, names)}/${fullPath}`;
  if (
    scheme === "home" ||
    (scheme === "scratch" && owner?.kind === "work" && owner.workHandle !== currentWorkHandle)
  )
    return inArea(scheme, owner, names, fullPath);
  return includeFolder ? fullPath : name;
}

export function folderDisplayName(uriOrPath: string): string {
  const { scheme, path } = parseContextLocation(uriOrPath);
  const place = scheme ? areaOf(scheme, path) : null;
  if (place && place.area !== (scheme && schemeLabel(scheme)) && !place.rest) return place.area;
  const segment = path.split("/").filter(Boolean).at(-1);
  return segment !== undefined
    ? readSegment(segment).name
    : scheme
      ? schemeLabel(scheme)
      : t`Untitled document`;
}
