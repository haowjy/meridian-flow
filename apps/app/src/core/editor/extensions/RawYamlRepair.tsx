import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { serializeFrontmatter, splitFrontmatter } from "@meridian/markup/frontmatter";
import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { applyTextSplice, textSplice } from "@/core/properties/text-splice";
import { endUndoStep } from "../editor-history";

export function RawYamlRepair({
  editor,
  getPos,
  text,
  editable,
}: {
  editor: Editor;
  getPos: () => number | undefined;
  text: string;
  editable: boolean;
}) {
  const [draft, setDraft] = useState<{ base: string; text: string }>();
  const value = draft?.text ?? text;
  const hasFence = Boolean(splitFrontmatter(serializeFrontmatter(value)).body);
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-xs text-destructive">
        <Trans>These properties contain unreadable YAML.</Trans>
      </p>
      <textarea
        aria-label={t`Properties YAML`}
        value={value}
        readOnly={!editable}
        spellCheck={false}
        onChange={(event) => setDraft({ base: draft?.base ?? text, text: event.target.value })}
        rows={5}
        className="focus-ring w-full rounded-sm border border-border-subtle bg-ink-fill p-2 font-mono text-xs"
      />
      {editable && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={!draft || hasFence}
          onClick={() => {
            const pos = getPos();
            if (pos === undefined || !draft || !editor.isEditable) return;
            const current = editor.state.doc.nodeAt(pos);
            if (current?.type.name !== "frontmatter") return;
            const next = applyTextSplice(draft.base, draft.text, current.textContent);
            if (splitFrontmatter(serializeFrontmatter(next)).body) return;
            const { from, to, insert } = textSplice(current.textContent, next);
            endUndoStep(editor.state);
            editor.view.dispatch(
              editor.state.tr.replaceWith(
                pos + 1 + from,
                pos + 1 + to,
                insert ? editor.schema.text(insert) : [],
              ),
            );
            endUndoStep(editor.state);
            setDraft(undefined);
          }}
        >
          <Trans>Apply YAML</Trans>
        </Button>
      )}
      {hasFence && (
        <p className="text-xs text-muted-foreground">
          <Trans>Leave the opening and closing fences out of Properties.</Trans>
        </p>
      )}
    </div>
  );
}
