import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { FieldDef, SkillFields as MarsSkillFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { AlignLeft, CheckSquare } from "lucide-react";
import { useId, useState } from "react";
import { AddFieldControl, type AddFieldOption } from "./AddFieldControl";
import { type AnchoredFindings, SKILL_OWNED_KEYS } from "./anchored-findings";
import {
  DefinitionPropertyRow,
  fieldIconComponentForShape,
  PROPERTY_ICON_CLASS,
  PropertyCheckbox,
  UnaddressableRowNotice,
} from "./DefinitionRow";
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
  const modelId = useId();
  const userId = useId();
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

  const { catalog, catalogByKey, catalogRows, unknownRows } = partitionExtraFrontmatter(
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
      icon: fieldIconComponentForShape(def.shape),
      label: def.key,
      searchText: def.key,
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
      <DefinitionPropertyRow
        icon={<AlignLeft aria-hidden className={PROPERTY_ICON_CLASS} />}
        label={<Trans>Name</Trans>}
        labelDescription={catalogByKey.get("name")?.summary}
        fieldId="name"
        interactive={editable}
        findings={findings.get("field:name")}
        flashed={flashedFields.has("name")}
        reserveRemoveSlot={editable}
      >
        <DefinitionNameInput
          value={fields.name ?? ""}
          placeholder={slug}
          ariaLabel={t`Name`}
          autoFocus={openFieldId === "name"}
          editable={editable}
          held={held}
          write={write}
        />
      </DefinitionPropertyRow>

      <DefinitionPropertyRow
        icon={<AlignLeft aria-hidden className={PROPERTY_ICON_CLASS} />}
        label={<Trans>Description</Trans>}
        labelDescription={catalogByKey.get("description")?.summary}
        summary={fields.description?.trim() || t`Empty`}
        mutedSummary={!fields.description?.trim()}
        fieldId="description"
        open={openFieldId === "description"}
        interactive={editable}
        onToggle={() => onToggleField("description")}
        findings={findings.get("field:description")}
        flashed={flashedFields.has("description")}
        reserveRemoveSlot={editable}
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
      </DefinitionPropertyRow>

      <DefinitionPropertyRow
        icon={<CheckSquare aria-hidden className={PROPERTY_ICON_CLASS} />}
        label={<Trans>Automatic</Trans>}
        labelHtmlFor={modelId}
        labelDescription={catalogByKey.get("model-invocable")?.summary}
        fieldId="model-invocable"
        interactive={editable}
        findings={findings.get("field:model-invocable")}
        flashed={flashedFields.has("model-invocable")}
        reserveRemoveSlot={editable}
      >
        <div className="flex items-center gap-2 px-2">
          <PropertyCheckbox
            id={modelId}
            ariaLabel={t`Agents use it when it fits`}
            checked={fields["model-invocable"]}
            disabled={!editable}
            readOnly={held}
            onCheckedChange={(checked) =>
              toggleSwitch("model-invocable", checked, setModelUnaddressable)
            }
          />
          <label htmlFor={modelId} className="cursor-pointer leading-4 text-foreground select-none">
            <Trans>Agents use it when it fits</Trans>
          </label>
          {modelUnaddressable ? <UnaddressableRowNotice /> : null}
        </div>
      </DefinitionPropertyRow>

      <DefinitionPropertyRow
        icon={<CheckSquare aria-hidden className={PROPERTY_ICON_CLASS} />}
        label={<Trans>Slash menu</Trans>}
        labelHtmlFor={userId}
        labelDescription={catalogByKey.get("user-invocable")?.summary}
        fieldId="user-invocable"
        interactive={editable}
        findings={findings.get("field:user-invocable")}
        flashed={flashedFields.has("user-invocable")}
        reserveRemoveSlot={editable}
      >
        <div className="flex items-center gap-2 px-2">
          <PropertyCheckbox
            id={userId}
            ariaLabel={t`You can start it with /`}
            checked={fields["user-invocable"]}
            disabled={!editable}
            readOnly={held}
            onCheckedChange={(checked) =>
              toggleSwitch("user-invocable", checked, setUserUnaddressable)
            }
          />
          <label htmlFor={userId} className="cursor-pointer leading-4 text-foreground select-none">
            <Trans>You can start it with /</Trans>
          </label>
          {userUnaddressable ? <UnaddressableRowNotice /> : null}
        </div>
      </DefinitionPropertyRow>

      {catalogRows.map(({ def, value }) => (
        <GenericFieldRow
          key={def.key}
          editor={editor}
          path={[def.key]}
          value={value}
          shape={def.shape}
          helpSummary={def.summary}
          flowUse={flowUseOf("skill", def.key)}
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
