import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Copy, Ellipsis } from "lucide-react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ChooserMark } from "@/components/ui/marks";
import { editorChromeAttributes } from "@/core/editor/chrome";
import { fenceLanguageLabel } from "@/core/editor/objects";
import {
  EditorMenu,
  useChromeSuppressed,
  useEditorChrome,
  useObjectOverlayCorner,
} from "@/features/editor/chrome";
import { FenceLanguageItems, FenceShapeItems, fenceLanguage } from "./fence-menu-items";
import type { ObjectSurfaceTarget } from "./object-anchors";
import { copyText } from "./object-commands";
import type { RunVerb } from "./verb-feedback";

export type ObjectRowMenu = "overflow" | "language";

export type CodeBlockChipsProps = {
  editor: Editor;
  target: ObjectSurfaceTarget;
  visible: boolean;
  menu: ObjectRowMenu | null;
  onMenuChange: (menu: ObjectRowMenu | null) => void;
  run: RunVerb;
};

export function CodeBlockChips({
  editor,
  target,
  visible,
  menu,
  onMenuChange,
  run,
}: CodeBlockChipsProps) {
  const chrome = useEditorChrome(editor);
  const suppressed = useChromeSuppressed(editor);
  const placement = useObjectOverlayCorner(editor, { inside: target.container });
  const openChange = (which: ObjectRowMenu) => (open: boolean) => {
    if (open) onMenuChange(which);
    else if (menu === which) onMenuChange(null);
  };

  if (!placement || !chrome) return null;

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: the mousedown only keeps the caret where it was; every control inside is a button
    <div
      className="meridian-object-overlay meridian-code-chips"
      data-code-chips=""
      data-state={visible && !suppressed ? "open" : "closed"}
      data-placement={placement.placement}
      contentEditable={false}
      {...editorChromeAttributes(chrome)}
      style={placement.style}
      onMouseDown={(event) => event.preventDefault()}
    >
      <EditorMenu
        editor={editor}
        id="code-language"
        open={menu === "language"}
        onOpenChange={openChange("language")}
        align="start"
        trigger={
          <Button type="button" size="xs" variant="quiet" className="meridian-code-chip-language">
            <span className="truncate">{fenceLanguageLabel(fenceLanguage(target))}</span>
            <ChooserMark />
          </Button>
        }
      >
        <FenceLanguageItems editor={editor} target={target} />
      </EditorMenu>

      <span className="meridian-code-chips-divider" aria-hidden="true" />

      <div className="meridian-code-chip-actions">
        <IconButton
          type="button"
          size="xs"
          variant="quiet"
          label={t`Copy code`}
          onClick={() => run(copyText(target.node.textContent), "copy")}
        >
          <Copy aria-hidden />
        </IconButton>

        <EditorMenu
          editor={editor}
          id="code-overflow"
          open={menu === "overflow"}
          onOpenChange={openChange("overflow")}
          align="end"
          trigger={
            <IconButton type="button" size="xs" variant="quiet" label={t`More`}>
              <Ellipsis aria-hidden />
            </IconButton>
          }
        >
          <FenceShapeItems editor={editor} target={target} />
        </EditorMenu>
      </div>
    </div>,
    placement.container,
  );
}
