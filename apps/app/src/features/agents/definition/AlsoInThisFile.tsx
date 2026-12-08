import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { Editor } from "@tiptap/core";
import { useCallback } from "react";
import {
  PropertiesForm,
  type PropertiesWrite,
  type PropertyEntry,
} from "@/components/properties/PropertiesForm";
import { DefinitionRow, FieldFindings } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

export function AlsoInThisFile({
  editor,
  reading,
  ownedKeys,
  findings,
  editable,
  held,
  flashed = false,
  write,
  onRevealKey,
}: {
  editor: Editor;
  reading: ReadableDefinitionReading;
  ownedKeys: ReadonlySet<string>;
  findings?: readonly AgentFinding[];
  editable: boolean;
  held: boolean;
  flashed?: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const extraEntries: PropertyEntry[] = reading.frontmatter.filter(([key]) => !ownedKeys.has(key));

  const writeExtra = useCallback<PropertiesWrite>(
    (build, options) =>
      write((latest) => {
        const latestExtras = latest.frontmatter.filter(([key]) => !ownedKeys.has(key));
        return build(latestExtras);
      }, options),
    [ownedKeys, write],
  );

  if (extraEntries.length === 0 && !findings?.length && !editable) return null;

  return (
    <DefinitionRow label={<Trans>Also in this file</Trans>} fieldId="other" flashed={flashed}>
      <PropertiesForm
        editor={editor}
        entries={extraEntries}
        editable={editable}
        held={held}
        allowRename={false}
        reservedKeys={ownedKeys}
        addLabel={t`Add field`}
        onRevealKey={onRevealKey}
        write={writeExtra}
      />
      <FieldFindings findings={findings} />
    </DefinitionRow>
  );
}
