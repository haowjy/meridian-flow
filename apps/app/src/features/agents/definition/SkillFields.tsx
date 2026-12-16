import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { FieldDef, SkillFields as MarsSkillFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { useId, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { AddFieldControl, type AddFieldOption } from "./AddFieldControl";
import { type AnchoredFindings, SKILL_OWNED_KEYS } from "./anchored-findings";
import { PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import { DefinitionDescriptionInput, DefinitionNameInput } from "./DefinitionTextField";
import { definitionPath, type ReadableDefinitionReading } from "./definition-reading";
import {
  initialValueForShape,
  liveKeyDiagnostics,
  mergeLiveRowFindings,
  partitionExtraFrontmatter,
} from "./field-catalog";
import { flowUseOf } from "./flow-use";
import { GenericFieldRow } from "./GenericFieldRow";
import type { WriteField } from "./use-field-write";

export function SkillFields({
  editor,
  slug,
  reading,
  findings,
  editable,
  held,
  openFieldId,
  onToggleField,
  onOpenField,
  flashedFields,
  write,
}: {
  editor: Editor;
  slug: string;
  reading: ReadableDefinitionReading;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  openFieldId: string | null;
  onToggleField: (id: string) => void;
  onOpenField: (id: string) => void;
  flashedFields: ReadonlySet<string>;
  write: WriteField;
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

  const { catalog, catalogRows, unknownRows } = partitionExtraFrontmatter(
    "skill",
    reading,
    SKILL_OWNED_KEYS,
  );
  const existingKeys = new Set(reading.frontmatter.map(([key]) => key));
  const filePath = definitionPath("skill", slug);

  const addCatalogField = (def: FieldDef) => {
    const ok = write(
      [{ kind: "set", path: [def.key], value: initialValueForShape(def.shape, def.default) }],
      { discrete: true },
    );
    if (ok) onOpenField(def.key);
  };

  const primaryAddOptions: AddFieldOption[] = [];
  const ignoredAddOptions: AddFieldOption[] = [];
  for (const def of catalog) {
    if (SKILL_OWNED_KEYS.has(def.key) || existingKeys.has(def.key) || def.status !== "current") {
      continue;
    }
    const option: AddFieldOption = {
      id: def.key,
      label: <span className="font-mono text-xs">{def.key}</span>,
      summary: def.summary,
      onSelect: () => addCatalogField(def),
    };
    if (flowUseOf("skill", def.key) === "ignores") ignoredAddOptions.push(option);
    else primaryAddOptions.push(option);
  }

  const addCustomKey = (trimmed: string): boolean => {
    const ok = write([{ kind: "set", path: [trimmed], value: "" }], { discrete: true });
    if (ok) onOpenField(trimmed);
    return ok;
  };

  return (
    <div className="flex flex-col gap-0.5">
      <PropertyFieldRow
        label={<Trans>Name</Trans>}
        summary={fields.name?.trim() || slug}
        mutedSummary={!fields.name?.trim()}
        fieldId="name"
        open={openFieldId === "name"}
        onToggle={() => onToggleField("name")}
        findings={findings.get("field:name")}
        flashed={flashedFields.has("name")}
      >
        <DefinitionNameInput
          editor={editor}
          value={fields.name ?? ""}
          placeholder={slug}
          ariaLabel={t`Name`}
          editable={editable}
          held={held}
          write={write}
        />
      </PropertyFieldRow>

      <PropertyFieldRow
        label={<Trans>Description</Trans>}
        summary={fields.description?.trim() || t`Empty`}
        mutedSummary={!fields.description?.trim()}
        fieldId="description"
        open={openFieldId === "description"}
        onToggle={() => onToggleField("description")}
        findings={findings.get("field:description")}
        flashed={flashedFields.has("description")}
      >
        <DefinitionDescriptionInput
          editor={editor}
          value={fields.description ?? ""}
          placeholder={t`When to use this skill`}
          ariaLabel={t`Description`}
          editable={editable}
          held={held}
          write={write}
        />
      </PropertyFieldRow>

      <PropertyFieldRow
        label={<Trans>Agents can load it</Trans>}
        summary={fields["model-invocable"] ? t`Yes` : t`No`}
        fieldId="model-invocable"
        open={openFieldId === "model-invocable"}
        onToggle={() => onToggleField("model-invocable")}
        findings={findings.get("field:model-invocable")}
        flashed={flashedFields.has("model-invocable")}
      >
        <div className="flex items-center gap-2 py-0.5">
          <Switch
            id={modelId}
            aria-label={t`Agents can load it`}
            checked={fields["model-invocable"]}
            disabled={!editable}
            aria-readonly={held || undefined}
            onCheckedChange={(checked) =>
              toggleSwitch("model-invocable", checked, setModelUnaddressable)
            }
          />
          <label htmlFor={modelId} className="text-xs text-muted-foreground">
            {fields["model-invocable"] ? t`Yes` : t`No`}
          </label>
        </div>
        {modelUnaddressable ? <UnaddressableRowNotice /> : null}
      </PropertyFieldRow>

      <PropertyFieldRow
        label={<Trans>In the / menu</Trans>}
        summary={fields["user-invocable"] ? t`Yes` : t`No`}
        fieldId="user-invocable"
        open={openFieldId === "user-invocable"}
        onToggle={() => onToggleField("user-invocable")}
        findings={findings.get("field:user-invocable")}
        flashed={flashedFields.has("user-invocable")}
      >
        <div className="flex items-center gap-2 py-0.5">
          <Switch
            id={userId}
            aria-label={t`In the / menu`}
            checked={fields["user-invocable"]}
            disabled={!editable}
            aria-readonly={held || undefined}
            onCheckedChange={(checked) =>
              toggleSwitch("user-invocable", checked, setUserUnaddressable)
            }
          />
          <label htmlFor={userId} className="text-xs text-muted-foreground">
            {fields["user-invocable"] ? t`Yes` : t`No`}
          </label>
        </div>
        {userUnaddressable ? <UnaddressableRowNotice /> : null}
      </PropertyFieldRow>

      {catalogRows.map(({ def, value }) => (
        <GenericFieldRow
          key={def.key}
          editor={editor}
          path={[def.key]}
          value={value}
          shape={def.shape}
          helpSummary={def.summary}
          flowUse={flowUseOf("skill", def.key)}
          ignoredTooltip={t`It applies when this skill runs in another tool.`}
          open={openFieldId === def.key}
          onToggle={() => onToggleField(def.key)}
          findings={findings.get(`field:${def.key}`)}
          editable={editable}
          held={held}
          flashed={flashedFields.has(def.key)}
          write={write}
        />
      ))}

      {unknownRows.map(([key, value]) => {
        const { unknownDiagnostic, retiredDiagnostic } = liveKeyDiagnostics(reading, key);
        const rowFindings = mergeLiveRowFindings(
          findings.get(`field:${key}`),
          [retiredDiagnostic, unknownDiagnostic],
          filePath,
        );
        return (
          <GenericFieldRow
            key={key}
            editor={editor}
            path={[key]}
            value={value}
            unknownMark={unknownDiagnostic?.message}
            open={openFieldId === key}
            onToggle={() => onToggleField(key)}
            findings={rowFindings}
            editable={editable}
            held={held}
            flashed={flashedFields.has(key)}
            write={write}
          />
        );
      })}

      <AddFieldControl
        primaryOptions={primaryAddOptions}
        ignoredOptions={ignoredAddOptions}
        editable={editable}
        held={held}
        canAddCustomKey={(key) => !SKILL_OWNED_KEYS.has(key) && !existingKeys.has(key)}
        onAddCustomKey={addCustomKey}
      />
    </div>
  );
}
