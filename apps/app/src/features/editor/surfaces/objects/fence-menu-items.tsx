import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Code2, Copy, CopyPlus, Trash2, WrapText } from "lucide-react";
import { useEffect, useState } from "react";

import {
  canonicalFenceLanguage,
  FENCE_LANGUAGE_IDS,
  fenceLanguageLabel,
  PLAIN_LANGUAGE,
} from "@/core/editor/objects";
import {
  EditorMenuCheckboxItem,
  EditorMenuItem,
  EditorMenuRadioGroup,
  EditorMenuRadioItem,
  EditorMenuSeparator,
  EditorMenuSub,
  EditorMenuSubContent,
  EditorMenuSubTrigger,
} from "@/features/editor/chrome";
import type { ObjectSurfaceTarget } from "./object-anchors";
import { copyText, deleteObject, duplicateObject, setFenceLanguage } from "./object-commands";
import type { RunVerb } from "./verb-feedback";

export function fenceLanguage(target: ObjectSurfaceTarget): string {
  return canonicalFenceLanguage(target.node.attrs.language);
}

type FenceMenuProps = {
  editor: Editor;
  target: ObjectSurfaceTarget;
};

export function FenceLanguageItems({ editor, target }: FenceMenuProps) {
  const current = fenceLanguage(target);
  return (
    <EditorMenuRadioGroup
      value={current}
      onValueChange={(next) => {
        // Radix reports the checked item again on re-pick; keep the writer's alias (js stays js).
        if (next === current) return;
        setFenceLanguage(editor, target.pos, next === PLAIN_LANGUAGE ? "" : next);
      }}
    >
      {FENCE_LANGUAGE_IDS.map((id) => (
        <EditorMenuRadioItem key={id} value={id}>
          {fenceLanguageLabel(id)}
        </EditorMenuRadioItem>
      ))}
    </EditorMenuRadioGroup>
  );
}

export function FenceShapeItems({ editor, target }: FenceMenuProps) {
  const wrapped = useWrappedLines(target.element);

  return (
    <>
      <EditorMenuCheckboxItem
        checked={wrapped}
        onCheckedChange={(next) => setWrappedLines(target.element, next)}
      >
        <WrapText aria-hidden />
        {t`Wrap lines`}
      </EditorMenuCheckboxItem>
      <EditorMenuSeparator />
      <EditorMenuItem onSelect={() => duplicateObject(editor, target.pos)}>
        <CopyPlus aria-hidden />
        {t`Duplicate`}
      </EditorMenuItem>
      <EditorMenuSeparator />
      <EditorMenuItem variant="destructive" onSelect={() => deleteObject(editor, target.pos)}>
        <Trash2 aria-hidden />
        {t`Delete`}
      </EditorMenuItem>
    </>
  );
}

export function FenceMenuItems({
  editor,
  target,
  run,
}: FenceMenuProps & {
  run: RunVerb;
}) {
  const [languageOpen, setLanguageOpen] = useState(false);

  return (
    <>
      <EditorMenuSub open={languageOpen} onOpenChange={setLanguageOpen}>
        <EditorMenuSubTrigger data-fence-submenu="language">
          <Code2 aria-hidden />
          {t`Language`}
        </EditorMenuSubTrigger>
        <EditorMenuSubContent
          className="min-w-44"
          // Radix answers Escape inside a submenu by closing the whole menu,
          // which spends two steps of the walk home on one key (law 3).
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            setLanguageOpen(false);
          }}
        >
          <FenceLanguageItems editor={editor} target={target} />
        </EditorMenuSubContent>
      </EditorMenuSub>
      <EditorMenuItem onSelect={() => run(copyText(target.node.textContent), "copy")}>
        <Copy aria-hidden />
        {t`Copy code`}
      </EditorMenuItem>
      <EditorMenuSeparator />
      <FenceShapeItems editor={editor} target={target} />
    </>
  );
}

function useWrappedLines(element: HTMLElement): boolean {
  const [wrapped, setWrapped] = useState(element.dataset.wrap === "on");

  useEffect(() => {
    setWrapped(element.dataset.wrap === "on");
  }, [element]);

  useEffect(() => {
    const observer = new MutationObserver(() => setWrapped(element.dataset.wrap === "on"));
    observer.observe(element, { attributeFilter: ["data-wrap"] });
    return () => observer.disconnect();
  }, [element]);

  return wrapped;
}

function setWrappedLines(element: HTMLElement, wrapped: boolean): void {
  if (wrapped) element.dataset.wrap = "on";
  else delete element.dataset.wrap;
}
