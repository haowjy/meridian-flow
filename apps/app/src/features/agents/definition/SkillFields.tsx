import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { FieldDef, SkillFields as MarsSkillFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { AddFieldControl, type AddFieldOption } from "./AddFieldControl";
import { type AnchoredFindings, SKILL_OWNED_KEYS } from "./anchored-findings";
import { PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import {
  DefinitionDescriptionInput,
  DefinitionNameInput,
  InlineBooleanField,
} from "./DefinitionTextField";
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
  onCloseField,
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
  onCloseField: (id: string, options?: { restoreFocus?: boolean }) => void;
  flashedFields: ReadonlySet<string>;
  write: WriteField;
}) {
  const fields = reading.fields as MarsSkillFields;
  const [modelUnaddressable, setModelUnaddressable] = useState(false);
  const [userUnaddressable, setUserUnaddressable] = useState(false);

  const toggleSwitch = (
    key: "model-invocable" | "user-invocable",
    checked: boolean,
    setUnaddressable: (value: boolean) => void,
  ): boolean => {
    if (held || !editable) return false;
    const ok = write([{ kind: "set", path: [key], value: checked }], { discrete: true });
    setUnaddressable(!ok);
    return ok;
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
          value={fields.name ?? ""}
          placeholder={slug}
          ariaLabel={t`Name`}
          editable={editable}
          held={held}
          write={write}
          onClose={(opts) => onCloseField("name", opts)}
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
          value={fields.description ?? ""}
          placeholder={t`When to use this skill`}
          ariaLabel={t`Description`}
          editable={editable}
          held={held}
          write={write}
          onClose={(opts) => onCloseField("description", opts)}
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
        <InlineBooleanField
          value={fields["model-invocable"]}
          ariaLabel={t`Agents can load it`}
          editable={editable}
          held={held}
          onCommit={(checked) => toggleSwitch("model-invocable", checked, setModelUnaddressable)}
          onClose={(opts) => onCloseField("model-invocable", opts)}
        />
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
        <InlineBooleanField
          value={fields["user-invocable"]}
          ariaLabel={t`In the / menu`}
          editable={editable}
          held={held}
          onCommit={(checked) => toggleSwitch("user-invocable", checked, setUserUnaddressable)}
          onClose={(opts) => onCloseField("user-invocable", opts)}
        />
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
          onClose={(opts) => onCloseField(def.key, opts)}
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
            onClose={(opts) => onCloseField(key, opts)}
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
