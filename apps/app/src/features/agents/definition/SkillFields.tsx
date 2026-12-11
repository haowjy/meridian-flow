import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SkillFields as MarsSkillFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { useId, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { AlsoInThisFile } from "./AlsoInThisFile";
import { type AnchoredFindings, SKILL_OWNED_KEYS } from "./anchored-findings";
import { DefinitionRow, FieldFindings, UnaddressableRowNotice } from "./DefinitionRow";
import { DefinitionDescriptionInput, DefinitionNameInput } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

export function SkillFields({
  editor,
  slug,
  reading,
  findings,
  editable,
  held,
  flashedFields,
  write,
  onRevealKey,
}: {
  editor: Editor;
  slug: string;
  reading: ReadableDefinitionReading;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  flashedFields: ReadonlySet<string>;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const fields = reading.fields as MarsSkillFields;
  const modelId = useId();
  const userId = useId();
  const [modelUnaddressable, setModelUnaddressable] = useState(false);
  const [userUnaddressable, setUserUnaddressable] = useState(false);

  const toggleSwitch = (
    key: "model-invocable" | "user-invocable",
    checked: boolean,
    setUnaddressable: (value: boolean) => void,
  ) => {
    if (held || !editable) return;
    const ok = write([{ kind: "set", path: [key], value: checked }]);
    setUnaddressable(!ok);
  };

  return (
    <>
      <DefinitionNameInput
        editor={editor}
        value={fields.name ?? ""}
        placeholder={slug}
        ariaLabel={t`Name`}
        editable={editable}
        held={held}
        flashed={flashedFields.has("name")}
        write={write}
        onRevealKey={onRevealKey}
      />
      <FieldFindings findings={findings.get("field:name")} className="mb-1" />

      <DefinitionDescriptionInput
        editor={editor}
        value={fields.description ?? ""}
        placeholder={t`When to use this skill`}
        ariaLabel={t`Description`}
        editable={editable}
        held={held}
        flashed={flashedFields.has("description")}
        write={write}
        onRevealKey={onRevealKey}
      />
      <FieldFindings findings={findings.get("field:description")} />

      <div className="h-2.5" />

      <DefinitionRow
        label={<Trans>Agents can load it</Trans>}
        fieldId="model-invocable"
        htmlFor={modelId}
        flashed={flashedFields.has("model-invocable")}
      >
        <div className="flex items-center pt-1 max-md:min-h-11 max-md:pt-0 coarse:min-h-11 coarse:pt-0">
          <Switch
            id={modelId}
            checked={fields["model-invocable"]}
            disabled={!editable}
            aria-readonly={held || undefined}
            onCheckedChange={(checked) =>
              toggleSwitch("model-invocable", checked, setModelUnaddressable)
            }
          />
        </div>
        {modelUnaddressable ? (
          <UnaddressableRowNotice onReveal={() => onRevealKey("model-invocable")} />
        ) : null}
        <FieldFindings findings={findings.get("field:model-invocable")} />
      </DefinitionRow>

      <DefinitionRow
        label={<Trans>In the / menu</Trans>}
        fieldId="user-invocable"
        htmlFor={userId}
        flashed={flashedFields.has("user-invocable")}
      >
        <div className="flex items-center pt-1 max-md:min-h-11 max-md:pt-0 coarse:min-h-11 coarse:pt-0">
          <Switch
            id={userId}
            checked={fields["user-invocable"]}
            disabled={!editable}
            aria-readonly={held || undefined}
            onCheckedChange={(checked) =>
              toggleSwitch("user-invocable", checked, setUserUnaddressable)
            }
          />
        </div>
        {userUnaddressable ? (
          <UnaddressableRowNotice onReveal={() => onRevealKey("user-invocable")} />
        ) : null}
        <FieldFindings findings={findings.get("field:user-invocable")} />
      </DefinitionRow>

      <AlsoInThisFile
        editor={editor}
        reading={reading}
        ownedKeys={SKILL_OWNED_KEYS}
        findings={findings.get("other")}
        editable={editable}
        held={held}
        flashed={flashedFields.has("other")}
        write={write}
        onRevealKey={onRevealKey}
      />
    </>
  );
}
