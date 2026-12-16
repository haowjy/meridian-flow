import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import {
  Bold,
  ChevronRight,
  Code,
  Italic,
  Link as LinkIcon,
  MessageSquareDashed,
  MessageSquarePlus,
  MessageSquareQuote,
  Repeat,
  Strikethrough,
} from "lucide-react";
import { type ComponentType, useEffect, useRef, useState } from "react";

import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { openLinkForm } from "@/core/editor/links/editor";
import { documentDisplayName } from "@/features/chat/document-display-name";
import { formatPassageFoldedText, useStageInChat } from "@/features/chat/stage-in-chat";
import { cn } from "@/lib/utils";
import {
  EditorMenu,
  EditorMenuItem,
  EditorMenuSeparator,
  EditorMenuSub,
  EditorMenuSubContent,
  EditorMenuSubTrigger,
} from "../../chrome";
import { useEditorCommentActions } from "../../comments";
import { useEditorScope } from "../../editor-scope";
import { highlightRange } from "../../range-highlight";
import { TableCaretMenuItems } from "../table";
import { BLOCK_TYPE_IDS, type BlockedSubject, BlockTypeMenuItem, toggleTextMark } from "../toolbar";
import { ClipboardMenuItems } from "./clipboard-menu";
import {
  addLinkLabel,
  formattingBlockedMessage,
  formattingMarkLabel,
  turnIntoLabel,
} from "./formatting-copy";
import {
  FORMATTING_MARK_IDS,
  FORMATTING_MARKS,
  type FormattingItemState,
  type FormattingMarkId,
  type FormattingMenuModel,
  formattingMenuModel,
} from "./formatting-menu-items";
import type { FormattingMenuPoint } from "./formatting-triggers";
import { useFormattingMenuDoors } from "./useFormattingMenuDoors";

const MARK_ICONS: Record<FormattingMarkId, ComponentType<{ className?: string }>> = {
  bold: Bold,
  italic: Italic,
  strike: Strikethrough,
  code: Code,
  inlineComment: MessageSquareDashed,
};

const menuSelectionKey = new PluginKey<DecorationSet>("formatting-menu-selection");

export function FormattingMenu({ editor }: { editor: Editor }) {
  const [anchor, setAnchor] = useState<FormattingMenuPoint | null>(null);
  const commentActions = useEditorCommentActions();
  const scope = useEditorScope();
  const { canEditSpace } = useSpaceRole(scope.projectId ?? "");
  const canAddToChat = Boolean(
    scope.projectId && scope.documentId && scope.holderUri && canEditSpace,
  );
  const stageInChat = useStageInChat(scope.projectId);
  const skipReturnFocus = useRef(false);

  const handleAddToChat = () => {
    if (!scope.documentId || !scope.holderUri) return;
    skipReturnFocus.current = true;
    const { state } = editor;
    let { from, to } = state.selection;
    if (from === to) {
      const { $from } = state.selection;
      if ($from.parent.isTextblock) {
        from = $from.start();
        to = $from.end();
      }
    }
    const passage = state.doc.textBetween(from, to, "\n\n").trim();
    const docTitle = documentDisplayName(scope.holderUri);
    const reference = {
      kind: "document" as const,
      documentId: scope.documentId,
      uri: scope.holderUri,
      label: docTitle,
    };
    if (!passage) {
      stageInChat({ reference });
      return;
    }
    stageInChat({
      reference,
      folded: {
        summary: t`Passage from ${docTitle}`,
        text: formatPassageFoldedText(docTitle, passage),
      },
    });
  };

  useFormattingMenuDoors(editor, setAnchor);

  // Keep the selection highlight painted while the context menu holds focus.
  useEffect(() => {
    if (!anchor || editor.isDestroyed) return;
    const { from, to, empty } = editor.state.selection;
    if (empty) return;
    return highlightRange(editor, menuSelectionKey, from, to, "meridian-preserved-selection");
  }, [anchor, editor]);

  const lastModel = useRef<FormattingMenuModel | null>(null);
  if (anchor) lastModel.current = formattingMenuModel(editor);
  const model = lastModel.current;

  return (
    <EditorMenu
      editor={editor}
      id="formatting-menu"
      open={anchor !== null}
      onOpenChange={(open) => {
        if (!open) setAnchor(null);
      }}
      at={anchor}
      returnFocus={() => {
        if (skipReturnFocus.current) {
          skipReturnFocus.current = false;
          return;
        }
        editor.commands.focus();
      }}
    >
      {model ? (
        <>
          <div className="flex items-center gap-0.5 px-1 py-0.5">
            {FORMATTING_MARK_IDS.map((id) => (
              <MarkButton key={id} id={id} state={model.marks[id]} editor={editor} />
            ))}
          </div>
          <EditorMenuSeparator />
          <TurnInto model={model} editor={editor} />
          <FormattingItem
            subject="link"
            label={addLinkLabel()}
            icon={LinkIcon}
            state={model.link}
            // The link lane's own surface, not a second copy of it: a link
            // made here and a link made from Ctrl+K or the toolbar commit
            // through one flow, and it hangs at the phrase the writer
            // selected rather than at the menu that opened it.
            //
            // Synchronously: the form registers its layer before the menu
            // finishes closing, and `useChromeLayer` hands the caret back
            // only when nothing succeeded it.
            onSelect={() => openLinkForm(editor)}
          />
          {commentActions?.canComment ? (
            <EditorMenuItem onSelect={commentActions.openCommentComposer}>
              <MessageSquarePlus />
              {t`Add comment`}
            </EditorMenuItem>
          ) : null}
          {canAddToChat ? (
            <EditorMenuItem onSelect={handleAddToChat}>
              <MessageSquareQuote />
              {t`Add to chat`}
            </EditorMenuItem>
          ) : null}
          {model.inTable ? (
            <>
              <EditorMenuSeparator />
              <TableCaretMenuItems editor={editor} />
            </>
          ) : null}
          <EditorMenuSeparator />
          <ClipboardMenuItems editor={editor} closeMenu={() => setAnchor(null)} />
        </>
      ) : null}
    </EditorMenu>
  );
}

function MarkButton({
  id,
  state,
  editor,
}: {
  id: FormattingMarkId;
  state: FormattingItemState;
  editor: Editor;
}) {
  const label = formattingMarkLabel(id);
  const Icon = MARK_ICONS[id];

  return (
    <EditorMenuItem
      aria-label={label}
      aria-pressed={state.active || undefined}
      blockedReason={formattingBlockedMessage("mark", state.blockedBy)}
      className={cn("size-8 justify-center rounded-sm p-0", state.active && "bg-ink-fill-strong")}
      onSelect={() => toggleTextMark(editor, FORMATTING_MARKS[id])}
    >
      <Icon className="size-4 text-foreground" />
    </EditorMenuItem>
  );
}

function TurnInto({ model, editor }: { model: FormattingMenuModel; editor: Editor }) {
  const [open, setOpen] = useState(false);
  const label = turnIntoLabel();
  const blockedReason = formattingBlockedMessage("block-type", model.turnIntoBlockedBy);

  if (blockedReason) {
    return (
      <EditorMenuItem blockedReason={blockedReason}>
        <Repeat aria-hidden />
        {label}
        <ChevronRight className="ml-auto" aria-hidden />
      </EditorMenuItem>
    );
  }

  return (
    <EditorMenuSub open={open} onOpenChange={setOpen}>
      <EditorMenuSubTrigger>
        <Repeat aria-hidden />
        {label}
      </EditorMenuSubTrigger>
      <EditorMenuSubContent
        className="min-w-44"
        // Radix answers Escape inside a submenu by closing the whole menu,
        // which spends two steps of the walk home on one key (law 3). Taking
        // the key here closes this list and leaves the menu standing, so the
        // next Escape is the one that puts the writer back in the prose.
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        {BLOCK_TYPE_IDS.map((id) => (
          <BlockTypeMenuItem
            key={id}
            editor={editor}
            id={id}
            active={model.turnInto[id].active}
            blockedReason={formattingBlockedMessage("block-type", model.turnInto[id].blockedBy)}
          />
        ))}
      </EditorMenuSubContent>
    </EditorMenuSub>
  );
}

function FormattingItem({
  subject,
  label,
  shortcut,
  icon: Icon,
  state,
  onSelect,
}: {
  subject: BlockedSubject;
  label: string;
  shortcut?: string;
  icon: ComponentType<{ className?: string }>;
  state: FormattingItemState;
  onSelect: () => void;
}) {
  return (
    <EditorMenuItem
      blockedReason={formattingBlockedMessage(subject, state.blockedBy)}
      onSelect={onSelect}
      note={shortcut}
    >
      <Icon />
      {label}
    </EditorMenuItem>
  );
}
