import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Copy, ExternalLink, Pencil, Unlink } from "lucide-react";
import { useState } from "react";

import {
  canFollowLink,
  goneLinkDocumentId,
  type LinkMenuRequest,
  type LinkSurface,
  linkMenuRange,
  linkTargetLabel,
} from "@/core/editor/links";
import {
  followLinkFrom,
  openLinkForm,
  removeLinkAt,
  selectionCoversLink,
} from "@/core/editor/links/editor";
import {
  EditorMenu,
  EditorMenuItem,
  EditorMenuLabel,
  EditorMenuSeparator,
} from "@/features/editor/chrome";
import {
  type ClipboardAvailability,
  clipboardAccess,
  writeClipboardRichText,
  writeClipboardText,
} from "@/features/editor/clipboard";
import { shortcutLabel } from "@/lib/shortcut-label";

import { ClipboardMenuItems } from "../formatting";
import { documentLocationLabel } from "./link-location";
import { useLinkResolution } from "./useLinkResolution";

export function LinkMenu({
  editor,
  surface,
  menu,
}: {
  editor: Editor;
  surface: LinkSurface;
  menu: LinkMenuRequest;
}) {
  const close = () => surface.closeMenu();
  const resolution = useLinkResolution(editor, { ref: menu.ref, href: menu.href });
  const label =
    resolution?.state === "document"
      ? resolution.document.title
      : resolution?.state === "folder"
        ? resolution.folder.title
        : menu.target
          ? linkTargetLabel(menu.target)
          : menu.href;
  const followable =
    canFollowLink(menu.target, surface.navigator) &&
    (resolution?.state !== "gone" || Boolean(goneLinkDocumentId(resolution, { ref: menu.ref })));
  const [clipboard, setClipboard] = useState<ClipboardAvailability>(() => clipboardAccess().write);

  const location =
    resolution?.state === "document" ? documentLocationLabel(resolution.document) : null;

  return (
    <EditorMenu
      editor={editor}
      id="link-menu"
      at={menu.at}
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <EditorMenuLabel>{label}</EditorMenuLabel>
      {location ? <EditorMenuLabel className="pt-0">{location}</EditorMenuLabel> : null}
      {resolution?.state === "missing" ? (
        <EditorMenuLabel>{t`Doesn't exist yet`}</EditorMenuLabel>
      ) : null}
      {resolution?.state === "gone" ? (
        <EditorMenuLabel>{t`No longer available`}</EditorMenuLabel>
      ) : null}
      {followable ? (
        <EditorMenuItem
          onSelect={() => {
            followLinkFrom(editor, { ref: menu.ref, href: menu.href });
            close();
          }}
          note={shortcutLabel("Alt+Enter")}
        >
          <ExternalLink aria-hidden />
          {t`Open link`}
        </EditorMenuItem>
      ) : null}
      <EditorMenuItem
        blockedReason={clipboard === "available" ? null : t`Clipboard unavailable`}
        onSelect={(event) => {
          event.preventDefault();
          const range = linkMenuRange(menu);
          const internal = menu.target && menu.target.kind !== "external";
          const copied = internal
            ? editor.view.serializeForClipboard(editor.state.doc.slice(range.from, range.to))
            : null;
          const write = copied
            ? writeClipboardRichText(copied.dom.innerHTML, copied.text)
            : writeClipboardText(menu.href);
          void write.then((write) => {
            if (write.status === "done") close();
            else setClipboard("unavailable");
          });
        }}
      >
        <Copy aria-hidden />
        {menu.target && menu.target.kind !== "external" ? t`Copy reference` : t`Copy link address`}
      </EditorMenuItem>
      <EditorMenuItem
        onSelect={() => {
          editor.commands.setTextSelection(linkMenuRange(menu));
          openLinkForm(editor);
        }}
        note={shortcutLabel("Mod+K")}
      >
        <Pencil aria-hidden />
        {t`Edit link`}
      </EditorMenuItem>
      <EditorMenuSeparator />
      <EditorMenuItem
        onSelect={() => {
          removeLinkAt(editor, linkMenuRange(menu));
          close();
        }}
      >
        <Unlink aria-hidden />
        {t`Remove link`}
      </EditorMenuItem>
      <EditorMenuSeparator />
      <ClipboardMenuItems
        editor={editor}
        closeMenu={close}
        prepare={() => {
          if (selectionCoversLink(editor.state, linkMenuRange(menu))) return;
          editor.commands.setTextSelection(linkMenuRange(menu));
        }}
      />
    </EditorMenu>
  );
}
