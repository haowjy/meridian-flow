import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SkillFields as MarsSkillFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { PROPERTY_FIELD_CLASS } from "@/components/properties/property-field";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { type AnchoredFindings, SKILL_OWNED_KEYS } from "./anchored-findings";
import { PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import { DefinitionDescriptionInput, DefinitionNameInput } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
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
  const [addingCustom, setAddingCustom] = useState(false);
  const [customKey, setCustomKey] = useState("");
  const customInputRef = useRef<HTMLInputElement | null>(null);

  const toggleSwitch = (
    key: "model-invocable" | "user-invocable",
    checked: boolean,
    setUnaddressable: (value: boolean) => void,
  ) => {
    if (held || !editable) return;
    const ok = write([{ kind: "set", path: [key], value: checked }]);
    setUnaddressable(!ok);
  };

  const extraEntries = reading.frontmatter.filter(([key]) => !SKILL_OWNED_KEYS.has(key));
  const existingKeys = new Set(reading.frontmatter.map(([key]) => key));

  const commitCustomKey = () => {
    const trimmed = customKey.trim();
    if (!trimmed || SKILL_OWNED_KEYS.has(trimmed) || existingKeys.has(trimmed)) return;
    const ok = write([{ kind: "set", path: [trimmed], value: "" }], { discrete: true });
    if (ok) {
      setAddingCustom(false);
      setCustomKey("");
      onOpenField(trimmed);
    }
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

      {extraEntries.map(([key, value]) => (
        <GenericFieldRow
          key={key}
          editor={editor}
          path={[key]}
          value={value}
          flowUse={flowUseOf("skill", key)}
          open={openFieldId === key}
          onToggle={() => onToggleField(key)}
          findings={findings.get(`field:${key}`)}
          editable={editable}
          held={held}
          flashed={flashedFields.has(key)}
          write={write}
        />
      ))}

      {editable && addingCustom ? (
        <div className="flex items-center gap-1.5 px-2 py-1">
          <input
            ref={customInputRef}
            type="text"
            value={customKey}
            onChange={(event) => setCustomKey(event.target.value)}
            placeholder={t`Field name`}
            aria-label={t`New field name`}
            readOnly={held}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitCustomKey();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setAddingCustom(false);
                setCustomKey("");
              }
            }}
            onBlur={() => {
              if (!customKey.trim()) setAddingCustom(false);
              else commitCustomKey();
            }}
            className={cn(
              PROPERTY_FIELD_CLASS,
              "min-h-7 max-w-48 border-border-subtle bg-background py-1 font-mono text-xs text-foreground max-md:min-h-10",
            )}
          />
        </div>
      ) : editable ? (
        <div className="mt-0.5 flex items-center px-1">
          <button
            type="button"
            disabled={held}
            data-definition-add-field=""
            onClick={() => {
              setAddingCustom(true);
              requestAnimationFrame(() => customInputRef.current?.focus());
            }}
            className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-10 max-md:px-2.5 coarse:min-h-10 coarse:px-2.5"
          >
            <Plus aria-hidden className="size-3" />
            <span>
              <Trans>Add</Trans>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
