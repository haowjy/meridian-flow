import { t } from "@lingui/core/macro";
import type { OutputAccess, OutputCommentStatus, OutputKind } from "@meridian/contracts/outputs";

export const OUTPUT_KINDS: readonly OutputKind[] = [
  "review",
  "serial",
  "blog",
  "web-game",
  "roleplay",
  "video-export",
];

export function defaultAccessForKind(kind: OutputKind): OutputAccess {
  switch (kind) {
    case "review":
    case "video-export":
      return "unlisted";
    case "serial":
    case "blog":
    case "web-game":
    case "roleplay":
      return "public";
  }
}

export function supportsComments(kind: OutputKind): boolean {
  return kind === "review" || kind === "serial" || kind === "blog";
}

export function supportsRss(kind: OutputKind): boolean {
  return kind === "serial" || kind === "blog";
}

export function outputKindLabel(kind: OutputKind): string {
  switch (kind) {
    case "review":
      return t`Review link`;
    case "serial":
      return t`Web serial`;
    case "blog":
      return t`Blog`;
    case "web-game":
      return t`Web game`;
    case "roleplay":
      return t`Roleplay`;
    case "video-export":
      return t`Video export`;
  }
}

export function outputKindShortLabel(kind: OutputKind): string {
  switch (kind) {
    case "review":
      return t`Review`;
    case "serial":
      return t`Serial`;
    case "blog":
      return t`Blog`;
    case "web-game":
      return t`Web game`;
    case "roleplay":
      return t`Roleplay`;
    case "video-export":
      return t`Video export`;
  }
}

export function outputKindDescription(kind: OutputKind): string {
  switch (kind) {
    case "review":
      return t`Private snapshot with reader comments`;
    case "serial":
      return t`Chaptered reading site with RSS`;
    case "blog":
      return t`Posts site with RSS`;
    case "web-game":
      return t`Playable sandboxed bundle`;
    case "roleplay":
      return t`AI-guided play over published canon`;
    case "video-export":
      return t`Downloadable script, storyboard, and asset ZIP`;
  }
}

export function outputAccessLabel(access: OutputAccess): string {
  switch (access) {
    case "public":
      return t`Public`;
    case "unlisted":
      return t`Unlisted`;
    case "invite-only":
      return t`Invite-only`;
  }
}

export function outputCommentStatusLabel(status: OutputCommentStatus): string {
  switch (status) {
    case "open":
      return t`Open`;
    case "resolved":
      return t`Resolved`;
  }
}

export function publicOutputPath(kind: OutputKind, slugOrToken: string): string {
  const prefix = kind === "review" ? "/r/" : "/o/";
  return `${prefix}${encodeURIComponent(slugOrToken)}`;
}

export function publicOutputAbsoluteUrl(kind: OutputKind, slugOrToken: string): string {
  const path = publicOutputPath(kind, slugOrToken);
  return typeof window === "undefined" ? path : `${window.location.origin}${path}`;
}

export const OUTPUT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}
