import type { LinkTarget } from "@meridian/contracts";

export type InternalLinkNavigator = (request: {
  target: LinkTarget;
  ref: string | null;
  background?: boolean;
}) => void;

export type LinkClickIntent = { action: "place-caret" } | { action: "follow"; background: boolean };

export type LinkClickGesture = {
  button: number;
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  swept: boolean;
};

export const MIDDLE_BUTTON = 1;

export function linkClickIntent({
  button,
  altKey,
  shiftKey,
  ctrlKey,
  metaKey,
  swept,
}: LinkClickGesture): LinkClickIntent {
  if (button === MIDDLE_BUTTON) return { action: "follow", background: true };

  if (altKey) return { action: "place-caret" };
  if (shiftKey) return { action: "place-caret" };
  if (swept) return { action: "place-caret" };

  // Ctrl on Windows and Linux, Cmd on macOS. Taking both is safe: macOS turns
  // Ctrl+click into a context menu before it can become a click, and the claim
  // ladder has already answered that one.
  if (ctrlKey || metaKey) return { action: "follow", background: true };

  return { action: "follow", background: false };
}

export type LinkFollowResult = "opened" | "navigated" | "unavailable";

export type OpenExternalLink = (url: string) => void;

const openInNewTab: OpenExternalLink = (url) => {
  window.open(url, "_blank", "noopener,noreferrer");
};

export function canFollowLink(
  target: LinkTarget | null,
  navigator: InternalLinkNavigator | null,
): boolean {
  if (!target) return false;
  return target.kind === "external" || navigator !== null;
}

export type LinkFollowRequest = {
  target: LinkTarget | null;
  ref: string | null;
  background?: boolean;
};

export function followLink(
  { target, ref, background }: LinkFollowRequest,
  navigator: InternalLinkNavigator | null,
  open: OpenExternalLink = openInNewTab,
): LinkFollowResult {
  if (!target) return "unavailable";
  if (target.kind === "external") {
    open(target.url);
    return "opened";
  }
  if (!navigator) return "unavailable";
  navigator({ target, ref, ...(background ? { background: true } : {}) });
  return "navigated";
}
