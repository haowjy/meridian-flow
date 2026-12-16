import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFiles } from "@meridian/contracts/agents";
import type { AgentFields as MarsAgentFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { PROPERTY_FIELD_CLASS } from "@/components/properties/property-field";
import { ListRow } from "@/components/ui/list-row";
import { ResponsivePicker } from "@/components/ui/responsive-menu";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { AgentModelsField } from "./AgentModelsField";
import { AgentSkillsField, AgentSubagentsField } from "./AgentTokensField";
import { AgentToolsField } from "./AgentToolsField";
import { AGENT_OWNED_KEYS, type AnchoredFindings } from "./anchored-findings";
import { PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import { DefinitionDescriptionInput, DefinitionNameInput } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
import { flowUseOf } from "./flow-use";
import { GenericFieldRow } from "./GenericFieldRow";
import { readAgentToolRules, summarizeRole } from "./property-summaries";
import type { WriteField } from "./use-field-write";

type RoleValue = "primary" | "subagent";
type OptionalAgentField = "description" | "effort" | "skills" | "subagents" | "tools";

export function AgentFields({
  projectId,
  editor,
  slug,
  reading,
  filesQuery,
  findings,
  editable,
  held,
  openFieldId,
  onToggleField,
  onOpenField,
  flashedFields,
  write,
}: {
  projectId: string;
  editor: Editor;
  slug: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  openFieldId: string | null;
  onToggleField: (id: string) => void;
  onOpenField: (id: string) => void;
  flashedFields: ReadonlySet<string>;
  write: WriteField;
}) {
  const fields = reading.fields as MarsAgentFields;
  const [roleUnaddressable, setRoleUnaddressable] = useState(false);
  const [revealedOptional, setRevealedOptional] = useState<ReadonlySet<OptionalAgentField>>(
    () => new Set(),
  );
  const [addPickerOpen, setAddPickerOpen] = useState(false);
  const [addingCustom, setAddingCustom] = useState(false);
  const [customKey, setCustomKey] = useState("");
  const customInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveRole: RoleValue | null =
    fields.mode === "primary" ? "primary" : fields.mode === "subagent" ? "subagent" : null;

  const handleRoleChange = (nextRole: RoleValue | null) => {
    if (held || !editable || nextRole === effectiveRole) return;
    const ok = write((latest) => {
      const changes: PropertyChange[] = [
        nextRole
          ? { kind: "set", path: ["mode"], value: nextRole }
          : { kind: "remove", path: ["mode"] },
      ];
      if (
        (nextRole === "primary" || nextRole === null) &&
        latest.frontmatter.some(([key, value]) => key === "user-invocable" && value === false)
      ) {
        changes.push({ kind: "remove", path: ["user-invocable"] });
      }
      return changes;
    });
    setRoleUnaddressable(!ok);
  };

  const roleFindings = [
    ...(findings.get("field:mode") ?? []),
    ...(findings.get("field:user-invocable") ?? []),
  ];
  const roleSummary = summarizeRole(effectiveRole);

  const hasDescription =
    Boolean(fields.description?.trim()) ||
    Boolean(findings.get("field:description")?.length) ||
    revealedOptional.has("description") ||
    openFieldId === "description";

  const hasEffort =
    fields.effort !== null ||
    Boolean(findings.get("field:effort")?.length) ||
    revealedOptional.has("effort") ||
    openFieldId === "effort";

  const hasSkills =
    fields.skills.load.length > 0 ||
    fields.skills.available.length > 0 ||
    Boolean(findings.get("field:skills")?.length) ||
    revealedOptional.has("skills") ||
    openFieldId === "skills";

  const hasSubagents =
    fields.subagents.length > 0 ||
    Boolean(findings.get("field:subagents")?.length) ||
    revealedOptional.has("subagents") ||
    openFieldId === "subagents";

  const hasTools =
    readAgentToolRules(reading).length > 0 ||
    Boolean(findings.get("field:tools")?.length) ||
    revealedOptional.has("tools") ||
    openFieldId === "tools";

  const extraEntries = reading.frontmatter.filter(([key]) => !AGENT_OWNED_KEYS.has(key));
  const existingKeys = new Set(reading.frontmatter.map(([key]) => key));

  const hiddenOptional: Array<{ id: OptionalAgentField; label: string }> = [
    ...(!hasDescription ? [{ id: "description" as const, label: t`Description` }] : []),
    ...(!hasEffort ? [{ id: "effort" as const, label: t`Reasoning` }] : []),
    ...(!hasSkills ? [{ id: "skills" as const, label: t`Skills` }] : []),
    ...(!hasSubagents ? [{ id: "subagents" as const, label: t`Can call` }] : []),
    ...(!hasTools ? [{ id: "tools" as const, label: t`Tools` }] : []),
  ];

  const revealOptional = (id: OptionalAgentField) => {
    setRevealedOptional((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    onOpenField(id);
  };

  const commitCustomKey = () => {
    const trimmed = customKey.trim();
    if (!trimmed || AGENT_OWNED_KEYS.has(trimmed) || existingKeys.has(trimmed)) return;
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

      {hasDescription ? (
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
            placeholder={t`What it does, and when to pick it`}
            ariaLabel={t`Description`}
            editable={editable}
            held={held}
            write={write}
          />
        </PropertyFieldRow>
      ) : null}

      <PropertyFieldRow
        label={<Trans>Role</Trans>}
        summary={roleSummary.text}
        mutedSummary={roleSummary.muted}
        fieldId="mode"
        open={openFieldId === "mode"}
        onToggle={() => onToggleField("mode")}
        findings={roleFindings}
        flashed={flashedFields.has("mode")}
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <SegmentedTabs
            label={t`Role`}
            value={effectiveRole}
            onChange={handleRoleChange}
            allowDeselect
            options={[
              {
                value: "primary",
                label: t`Primary`,
                tooltip: t`Listed in the chat picker (not in other Agents' subagent roster). Click again to clear.`,
                disabled: !editable,
              },
              {
                value: "subagent",
                label: t`Subagent`,
                tooltip: t`Listed in other Agents' subagent roster (not in the chat picker). Click again to clear.`,
                disabled: !editable,
              },
            ]}
          />
          {effectiveRole !== null && editable ? (
            <button
              type="button"
              disabled={held}
              onClick={() => handleRoleChange(null)}
              className="focus-ring inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 max-md:min-h-10 max-md:px-2.5 coarse:min-h-10 coarse:px-2.5"
            >
              <X aria-hidden className="size-3" />
              <span>
                <Trans>
                  Clear<span className="sr-only"> role</span>
                </Trans>
              </span>
            </button>
          ) : null}
        </div>
        {roleUnaddressable ? <UnaddressableRowNotice /> : null}
      </PropertyFieldRow>

      <AgentModelsField
        editor={editor}
        reading={reading}
        findings={findings}
        editable={editable}
        held={held}
        modelsOpen={openFieldId === "models"}
        onToggleModels={() => onToggleField("models")}
        effortVisible={hasEffort}
        effortOpen={openFieldId === "effort"}
        onToggleEffort={() => onToggleField("effort")}
        modelsFlashed={flashedFields.has("models")}
        effortFlashed={flashedFields.has("effort")}
        write={write}
      />

      {hasSkills ? (
        <AgentSkillsField
          projectId={projectId}
          reading={reading}
          filesQuery={filesQuery}
          findings={findings}
          editable={editable}
          held={held}
          open={openFieldId === "skills"}
          onToggle={() => onToggleField("skills")}
          flashed={flashedFields.has("skills")}
          write={write}
        />
      ) : null}

      {hasSubagents ? (
        <AgentSubagentsField
          projectId={projectId}
          slug={slug}
          reading={reading}
          filesQuery={filesQuery}
          findings={findings}
          editable={editable}
          held={held}
          open={openFieldId === "subagents"}
          onToggle={() => onToggleField("subagents")}
          flashed={flashedFields.has("subagents")}
          write={write}
        />
      ) : null}

      {hasTools ? (
        <AgentToolsField
          reading={reading}
          findings={findings}
          editable={editable}
          held={held}
          open={openFieldId === "tools"}
          onToggle={() => onToggleField("tools")}
          flashed={flashedFields.has("tools")}
          write={write}
        />
      ) : null}

      {extraEntries.map(([key, value]) => (
        <GenericFieldRow
          key={key}
          editor={editor}
          path={[key]}
          value={value}
          flowUse={flowUseOf("agent", key)}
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
          <ResponsivePicker
            title={t`Add field`}
            open={addPickerOpen}
            onOpenChange={setAddPickerOpen}
            trigger={
              <button
                type="button"
                disabled={held}
                data-definition-add-field=""
                className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-10 max-md:px-2.5 coarse:min-h-10 coarse:px-2.5"
              >
                <Plus aria-hidden className="size-3" />
                <span>
                  <Trans>Add</Trans>
                </span>
              </button>
            }
          >
            <ul className="flex flex-col">
              {hiddenOptional.map((item) => (
                <li key={item.id}>
                  <ListRow
                    density="menu"
                    title={item.label}
                    onOpen={() => {
                      setAddPickerOpen(false);
                      revealOptional(item.id);
                    }}
                  />
                </li>
              ))}
              <li>
                <ListRow
                  density="menu"
                  title={t`Custom field…`}
                  onOpen={() => {
                    setAddPickerOpen(false);
                    setAddingCustom(true);
                    requestAnimationFrame(() => customInputRef.current?.focus());
                  }}
                />
              </li>
            </ul>
          </ResponsivePicker>
        </div>
      ) : null}
    </div>
  );
}
