import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFiles } from "@meridian/contracts/agents";
import type { FieldDef, AgentFields as MarsAgentFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { AlignLeft, CircleChevronDown, List, Wrench } from "lucide-react";
import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { AddFieldControl, type AddFieldOption } from "./AddFieldControl";
import { AgentModelsField } from "./AgentModelsField";
import { AgentSkillsField, AgentSubagentsField } from "./AgentTokensField";
import { AgentToolsField } from "./AgentToolsField";
import { AGENT_OWNED_KEYS, type AnchoredFindings } from "./anchored-findings";
import {
  DefinitionPropertyRow,
  fieldIconComponentForShape,
  PROPERTY_ICON_CLASS,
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
import { readAgentToolRules } from "./property-summaries";
import type { WriteField } from "./use-field-write";

type RoleValue = "primary" | "subagent";
type OptionalAgentField = "description" | "effort" | "skills" | "subagents" | "tools";
const ROLE_BOTH_SENTINEL = "__both__";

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
  onCloseField,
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
  onCloseField: (id: string, options?: { restoreFocus?: boolean }) => void;
  flashedFields: ReadonlySet<string>;
  write: WriteField;
}) {
  const fields = reading.fields as MarsAgentFields;
  const [roleUnaddressable, setRoleUnaddressable] = useState(false);
  const [revealedOptional, setRevealedOptional] = useState<ReadonlySet<OptionalAgentField>>(
    () => new Set(),
  );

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

  const { catalog, catalogByKey, catalogRows, unknownRows } = partitionExtraFrontmatter(
    "agent",
    reading,
    AGENT_OWNED_KEYS,
  );
  const existingKeys = new Set(reading.frontmatter.map(([key]) => key));
  const filePath = definitionPath("agent", slug);

  const revealOptional = (id: OptionalAgentField) => {
    setRevealedOptional((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    onOpenField(id);
  };

  const removeOptional = (id: OptionalAgentField) => {
    if (held || !editable) return;
    setRevealedOptional((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    if (openFieldId === id) onCloseField(id, { restoreFocus: false });
    if (existingKeys.has(id)) {
      write([{ kind: "remove", path: [id] }], { discrete: true });
    }
  };

  const addCatalogField = (def: FieldDef) => {
    const ok = write(
      [{ kind: "set", path: [def.key], value: initialValueForShape(def.shape, def.default) }],
      { discrete: true },
    );
    if (ok) onOpenField(def.key);
  };

  const primaryAddOptions: AddFieldOption[] = [
    ...(!hasDescription
      ? [
          {
            id: "description",
            icon: AlignLeft,
            label: t`Description`,
            searchText: "description",
            summary: catalogByKey.get("description")?.summary,
            onSelect: () => revealOptional("description"),
          },
        ]
      : []),
    ...(!hasEffort
      ? [
          {
            id: "effort",
            icon: CircleChevronDown,
            label: t`Reasoning`,
            searchText: "reasoning effort",
            summary: catalogByKey.get("effort")?.summary,
            onSelect: () => revealOptional("effort"),
          },
        ]
      : []),
    ...(!hasSkills
      ? [
          {
            id: "skills",
            icon: List,
            label: t`Skills`,
            searchText: "skills",
            summary: catalogByKey.get("skills")?.summary,
            onSelect: () => revealOptional("skills"),
          },
        ]
      : []),
    ...(!hasSubagents
      ? [
          {
            id: "subagents",
            icon: List,
            label: t`Can call`,
            searchText: "can call subagents",
            summary: catalogByKey.get("subagents")?.summary,
            onSelect: () => revealOptional("subagents"),
          },
        ]
      : []),
    ...(!hasTools
      ? [
          {
            id: "tools",
            icon: Wrench,
            label: t`Tools`,
            searchText: "tools",
            summary: catalogByKey.get("tools")?.summary,
            onSelect: () => revealOptional("tools"),
          },
        ]
      : []),
  ];

  const ignoredAddOptions: AddFieldOption[] = [];
  for (const def of catalog) {
    if (AGENT_OWNED_KEYS.has(def.key) || existingKeys.has(def.key) || def.status !== "current") {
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
    if (flowUseOf("agent", def.key) === "ignores") ignoredAddOptions.push(option);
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

      {hasDescription ? (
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
          onRemove={editable ? () => removeOptional("description") : undefined}
          removeLabel={t`Remove description`}
          removeDisabled={held}
        >
          <DefinitionDescriptionInput
            value={fields.description ?? ""}
            placeholder={t`What it does, and when to pick it`}
            ariaLabel={t`Description`}
            editable={editable}
            held={held}
            write={write}
            onClose={(opts) => onCloseField("description", opts)}
          />
        </DefinitionPropertyRow>
      ) : null}

      <DefinitionPropertyRow
        icon={<CircleChevronDown aria-hidden className={PROPERTY_ICON_CLASS} />}
        label={<Trans>Role</Trans>}
        labelDescription={catalogByKey.get("mode")?.summary}
        fieldId="mode"
        interactive={editable}
        findings={roleFindings}
        flashed={flashedFields.has("mode")}
        reserveRemoveSlot={editable}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Select
            value={effectiveRole ?? ROLE_BOTH_SENTINEL}
            disabled={!editable || held}
            onValueChange={(nextValue) =>
              handleRoleChange(nextValue === ROLE_BOTH_SENTINEL ? null : (nextValue as RoleValue))
            }
          >
            <SelectTrigger
              size="sm"
              aria-label={t`Role`}
              className="max-w-full min-w-0 gap-1.5 border-border-subtle px-2 py-0 text-xs text-foreground data-[size=sm]:h-6 max-md:data-[size=sm]:h-9"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem
                value={ROLE_BOTH_SENTINEL}
                note={t`Shown in the chat picker and callable by other Agents`}
              >
                {t`Both`}
              </SelectItem>
              <SelectItem
                value="primary"
                note={t`Shown in the chat picker, not called by other Agents`}
              >
                {t`In the chat picker`}
              </SelectItem>
              <SelectItem
                value="subagent"
                note={t`Other Agents can call it, not shown in the chat picker`}
              >
                {t`Other Agents can call it`}
              </SelectItem>
            </SelectContent>
          </Select>
          {roleUnaddressable ? <UnaddressableRowNotice /> : null}
        </div>
      </DefinitionPropertyRow>

      <AgentModelsField
        editor={editor}
        reading={reading}
        findings={findings}
        editable={editable}
        held={held}
        modelsOpen={openFieldId === "models"}
        onToggleModels={() => onToggleField("models")}
        modelsDescription={catalogByKey.get("models")?.summary}
        effortVisible={hasEffort}
        effortAutoFocus={openFieldId === "effort"}
        effortDescription={catalogByKey.get("effort")?.summary}
        onRemoveEffort={editable ? () => removeOptional("effort") : undefined}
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
          labelDescription={catalogByKey.get("skills")?.summary}
          onRemove={editable ? () => removeOptional("skills") : undefined}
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
          labelDescription={catalogByKey.get("subagents")?.summary}
          onRemove={editable ? () => removeOptional("subagents") : undefined}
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
          labelDescription={catalogByKey.get("tools")?.summary}
          onRemove={editable ? () => removeOptional("tools") : undefined}
          flashed={flashedFields.has("tools")}
          write={write}
        />
      ) : null}

      {catalogRows.map(({ def, value }) => (
        <GenericFieldRow
          key={def.key}
          editor={editor}
          path={[def.key]}
          value={value}
          shape={def.shape}
          helpSummary={def.summary}
          flowUse={flowUseOf("agent", def.key)}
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
        canAddCustomKey={(key) => !AGENT_OWNED_KEYS.has(key) && !existingKeys.has(key)}
        onAddCustomKey={addCustomKey}
      />
    </div>
  );
}
