import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFiles } from "@meridian/contracts/agents";
import type { FieldDef, AgentFields as MarsAgentFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { AlignLeft, CircleChevronDown, List, Wrench, X } from "lucide-react";
import { type FocusEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { AddFieldControl, type AddFieldOption } from "./AddFieldControl";
import { AgentModelsField } from "./AgentModelsField";
import { AgentSkillsField, AgentSubagentsField } from "./AgentTokensField";
import { AgentToolsField } from "./AgentToolsField";
import { AGENT_OWNED_KEYS, type AnchoredFindings } from "./anchored-findings";
import {
  fieldIconComponentForShape,
  PROPERTY_ICON_CLASS,
  PropertyFieldRow,
  UnaddressableRowNotice,
} from "./DefinitionRow";
import {
  type CloseField,
  DefinitionDescriptionInput,
  DefinitionNameInput,
  isStayingInFieldRow,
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
      label: <span className="font-mono text-xs">{def.key}</span>,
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
      <PropertyFieldRow
        icon={<AlignLeft aria-hidden className={PROPERTY_ICON_CLASS} />}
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

      {hasDescription ? (
        <PropertyFieldRow
          icon={<AlignLeft aria-hidden className={PROPERTY_ICON_CLASS} />}
          label={<Trans>Description</Trans>}
          summary={fields.description?.trim() || t`Empty`}
          mutedSummary={!fields.description?.trim()}
          clampLines={2}
          fieldId="description"
          open={openFieldId === "description"}
          onToggle={() => onToggleField("description")}
          findings={findings.get("field:description")}
          flashed={flashedFields.has("description")}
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
        </PropertyFieldRow>
      ) : null}

      <PropertyFieldRow
        icon={<CircleChevronDown aria-hidden className={PROPERTY_ICON_CLASS} />}
        label={<Trans>Role</Trans>}
        summary={roleSummary.text}
        mutedSummary={roleSummary.muted}
        fieldId="mode"
        open={openFieldId === "mode"}
        onToggle={() => onToggleField("mode")}
        findings={roleFindings}
        flashed={flashedFields.has("mode")}
      >
        <InlineRoleField
          value={effectiveRole}
          editable={editable}
          held={held}
          onChange={handleRoleChange}
          onClose={(opts) => onCloseField("mode", opts)}
        />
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
        onCloseEffort={(opts) => onCloseField("effort", opts)}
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

function InlineRoleField({
  value,
  editable,
  held,
  onChange,
  onClose,
}: {
  value: RoleValue | null;
  editable: boolean;
  held: boolean;
  onChange: (next: RoleValue | null) => void;
  onClose: CloseField;
}) {
  const initialRef = useRef(value);
  const groupRef = useRef<HTMLFieldSetElement | null>(null);

  useEffect(() => {
    const first = groupRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    first?.focus({ preventScroll: true });
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (value !== initialRef.current) onChange(initialRef.current);
      onClose({ restoreFocus: true });
    }
  };

  const handleBlur = (event: FocusEvent<HTMLFieldSetElement>) => {
    if (!isStayingInFieldRow(event.currentTarget, event.relatedTarget)) {
      onClose({ restoreFocus: false });
    }
  };

  return (
    <fieldset
      ref={groupRef}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      className="m-0 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-0 p-0"
    >
      <SegmentedTabs
        label={t`Role`}
        value={value}
        onChange={onChange}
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
      {value !== null && editable ? (
        <button
          type="button"
          disabled={held}
          onClick={() => onChange(null)}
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
    </fieldset>
  );
}
