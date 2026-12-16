import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Copy, ExternalLink, Pencil, Unlink, Upload } from "lucide-react";
import { useState } from "react";

import { fileDropHost, pickFileForUpload, replaceFileChip } from "@/core/editor/file-drop";

import {
  canFollowLink,
  type LinkMenuRequest,
  type LinkSurface,
  linkAnswerFollowable,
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
import { type ClipboardAvailability, clipboardAccess } from "@/features/editor/clipboard";
import { shortcutLabel } from "@/lib/shortcut-label";

import { ClipboardMenuItems } from "../formatting";
import { copyEditorLink } from "./link-helpers";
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
  const isAbandoned = resolution?.state === "abandoned";
  const isUploading = resolution?.state === "uploading";
  const canReupload = isAbandoned && editor.isEditable && fileDropHost(editor) !== null;
  const followable =
    canFollowLink(menu.target, surface.navigator) &&
    linkAnswerFollowable(resolution, { ref: menu.ref });
  const canMutate = editor.isEditable;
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
      {isUploading ? <EditorMenuLabel>{t`Uploading`}</EditorMenuLabel> : null}
      {isAbandoned ? <EditorMenuLabel>{t`This file never arrived`}</EditorMenuLabel> : null}
      {canReupload ? (
        <EditorMenuItem
          onSelect={() => {
            const chip = { ...linkMenuRange(menu), ref: menu.ref };
            close();
            pickFileForUpload((file) => {
              void replaceFileChip(editor, chip, file);
            });
          }}
        >
          <Upload aria-hidden />
          {t`Upload again`}
        </EditorMenuItem>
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
          void copyEditorLink(editor, {
            href: menu.href,
            internal: Boolean(menu.target && menu.target.kind !== "external"),
            range: linkMenuRange(menu),
          }).then((write) => {
            if (write.status === "done") close();
            else setClipboard("unavailable");
          });
        }}
      >
        <Copy aria-hidden />
        {menu.target && menu.target.kind !== "external" ? t`Copy reference` : t`Copy link address`}
      </EditorMenuItem>
      {canMutate ? (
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
      ) : null}
      <EditorMenuSeparator />
      <ClipboardMenuItems
        editor={editor}
        closeMenu={close}
        prepare={() => {
          if (selectionCoversLink(editor.state, linkMenuRange(menu))) return;
          editor.commands.setTextSelection(linkMenuRange(menu));
        }}
      />
      {canMutate ? (
        <>
          <EditorMenuSeparator />
          <EditorMenuItem
            variant="destructive"
            onSelect={() => {
              removeLinkAt(editor, linkMenuRange(menu));
              close();
            }}
          >
            <Unlink aria-hidden />
            {t`Remove link`}
          </EditorMenuItem>
        </>
      ) : null}
    </EditorMenu>
  );
}
