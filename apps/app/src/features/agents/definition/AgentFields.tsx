import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { AlsoInThisFile } from "./AlsoInThisFile";
import type { AnchoredFindings } from "./anchored-findings";
import { FieldFindings } from "./DefinitionRow";
import { DefinitionDescriptionInput, DefinitionNameInput } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { FieldChange } from "./field-write";

type WriteField = (changes: readonly FieldChange[], options?: { discrete?: boolean }) => boolean;

export const AGENT_SHELL_OWNED_KEYS = new Set(["name", "description"]);

export function AgentFields({
  editor,
  slug,
  reading,
  findings,
  editable,
  held,
  write,
  onRevealKey,
}: {
  editor: Editor;
  slug: string;
  reading: ReadableDefinitionReading;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  return (
    <>
      <DefinitionNameInput
        editor={editor}
        kind="agent"
        slug={slug}
        value={reading.fields.name ?? ""}
        placeholder={slug}
        ariaLabel={t`Name`}
        editable={editable}
        held={held}
        write={write}
        onRevealKey={onRevealKey}
      />
      <FieldFindings findings={findings.get("field:name")} className="mb-1" />

      <DefinitionDescriptionInput
        editor={editor}
        kind="agent"
        slug={slug}
        value={reading.fields.description ?? ""}
        placeholder={t`What it does, and when to pick it`}
        ariaLabel={t`Description`}
        editable={editable}
        held={held}
        write={write}
        onRevealKey={onRevealKey}
      />
      <FieldFindings findings={findings.get("field:description")} />

      <div className="h-2.5" />

      <AlsoInThisFile
        reading={reading}
        ownedKeys={AGENT_SHELL_OWNED_KEYS}
        findings={findings.get("other")}
        onRevealKey={onRevealKey}
      />
    </>
  );
}
