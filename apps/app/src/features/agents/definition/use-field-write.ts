import type { Editor } from "@tiptap/core";
import { useCallback } from "react";
import { endUndoStep } from "@/core/editor/editor-history";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { loadedMars } from "@/lib/mars-schema";
import {
  type DefinitionKind,
  definitionPath,
  definitionReading,
  isReadableReading,
  type ReadableDefinitionReading,
} from "./definition-reading";
import { fieldWrite } from "./field-write";

export type FieldWriteChanges =
  | readonly PropertyChange[]
  | ((reading: ReadableDefinitionReading) => readonly PropertyChange[]);

export type WriteField = (changes: FieldWriteChanges, options?: { discrete?: boolean }) => boolean;

export function useFieldWrite(
  editor: Editor | null,
  kind: DefinitionKind,
  slug: string,
  getPos: () => number | undefined,
): WriteField {
  return useCallback(
    (changes: FieldWriteChanges, { discrete = true } = {}): boolean => {
      const mars = loadedMars();
      if (!mars || !editor?.isEditable || editor.isDestroyed) return false;
      const pos = getPos();
      if (pos === undefined) return false;
      const node = editor.state.doc.nodeAt(pos);
      if (node?.type.name !== "frontmatter") return false;
      const reading = definitionReading(kind, slug, node);
      if (!isReadableReading(reading)) return false;
      const replacements = fieldWrite(
        definitionPath(kind, slug),
        node.textContent,
        typeof changes === "function" ? changes(reading) : changes,
        mars,
        reading,
      );
      if (!replacements) return false;
      if (!replacements.length) return true;
      if (discrete) endUndoStep(editor.state);
      // Each single-step transaction takes the Loro text-splice path, without touching the text between keys.
      for (const { from, to, insert } of replacements) {
        editor.view.dispatch(
          editor.state.tr.replaceWith(
            pos + 1 + from,
            pos + 1 + to,
            insert ? editor.schema.text(insert) : [],
          ),
        );
      }
      if (discrete) endUndoStep(editor.state);
      return true;
    },
    [editor, getPos, kind, slug],
  );
}
