import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFiles } from "@meridian/contracts/agents";
import type { AgentFields as MarsAgentFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { X } from "lucide-react";
import { useState } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { AgentModelsField } from "./AgentModelsField";
import { AgentSkillsField, AgentSubagentsField } from "./AgentTokensField";
import { AgentToolsField } from "./AgentToolsField";
import { AlsoInThisFile } from "./AlsoInThisFile";
import { AGENT_OWNED_KEYS, type AnchoredFindings } from "./anchored-findings";
import { DefinitionRow, FieldFindings, UnaddressableRowNotice } from "./DefinitionRow";
import { DefinitionDescriptionInput, DefinitionNameInput } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

type RoleValue = "primary" | "subagent";

export function AgentFields({
  projectId,
  editor,
  slug,
  reading,
  filesQuery,
  findings,
  editable,
  held,
  flashedFields,
  write,
  onRevealKey,
}: {
  projectId: string;
  editor: Editor;
  slug: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  flashedFields: ReadonlySet<string>;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const fields = reading.fields as MarsAgentFields;
  const [roleUnaddressable, setRoleUnaddressable] = useState(false);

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
        placeholder={t`What it does, and when to pick it`}
        ariaLabel={t`Description`}
        editable={editable}
        held={held}
        flashed={flashedFields.has("description")}
        write={write}
        onRevealKey={onRevealKey}
      />
      <FieldFindings findings={findings.get("field:description")} />

      <div className="h-2.5" />

      <DefinitionRow label={<Trans>Role</Trans>} fieldId="mode" flashed={flashedFields.has("mode")}>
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
              className="focus-ring inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 max-md:min-h-11 max-md:px-2.5 coarse:min-h-11 coarse:px-2.5"
            >
              <X aria-hidden className="size-3" />
              <span>
                <Trans>
                  Clear<span className="sr-only"> role</span>
                </Trans>
              </span>
            </button>
          ) : effectiveRole === null ? (
            <span className="text-xs text-muted-foreground">
              <Trans>Not set — in the chat picker and available to other Agents</Trans>
            </span>
          ) : null}
        </div>
        {roleUnaddressable ? <UnaddressableRowNotice onReveal={() => onRevealKey("mode")} /> : null}
        <FieldFindings findings={roleFindings} />
      </DefinitionRow>

      <AgentModelsField
        editor={editor}
        reading={reading}
        findings={findings}
        editable={editable}
        held={held}
        modelsFlashed={flashedFields.has("models")}
        effortFlashed={flashedFields.has("effort")}
        write={write}
        onRevealKey={onRevealKey}
      />

      <AgentSkillsField
        projectId={projectId}
        reading={reading}
        filesQuery={filesQuery}
        findings={findings}
        editable={editable}
        held={held}
        flashed={flashedFields.has("skills")}
        write={write}
        onRevealKey={onRevealKey}
      />

      <AgentSubagentsField
        projectId={projectId}
        slug={slug}
        reading={reading}
        filesQuery={filesQuery}
        findings={findings}
        editable={editable}
        held={held}
        flashed={flashedFields.has("subagents")}
        write={write}
        onRevealKey={onRevealKey}
      />

      <AgentToolsField
        reading={reading}
        findings={findings}
        editable={editable}
        held={held}
        flashed={flashedFields.has("tools")}
        write={write}
        onRevealKey={onRevealKey}
      />

      <AlsoInThisFile
        editor={editor}
        reading={reading}
        ownedKeys={AGENT_OWNED_KEYS}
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
