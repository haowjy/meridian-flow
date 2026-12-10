import type { Editor } from "@tiptap/core";
import { useCallback } from "react";
import { endUndoStep } from "@/core/editor/editor-history";
import { FIELD_WRITE_META } from "@/core/editor/extensions/source-prefix-fold";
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
): WriteField {
  return useCallback(
    (changes: FieldWriteChanges, { discrete = true } = {}): boolean => {
      const mars = loadedMars();
      if (!mars || !editor?.isEditable || editor.isDestroyed) return false;
      const node = editor.state.doc.firstChild;
      if (node?.type.name !== "code_block") return false;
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
          editor.state.tr
            .replaceWith(from + 1, to + 1, insert ? editor.schema.text(insert) : [])
            .setMeta(FIELD_WRITE_META, true),
        );
      }
      if (discrete) endUndoStep(editor.state);
      return true;
    },
    [editor, kind, slug],
  );
}
