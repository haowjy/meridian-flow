import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFiles } from "@meridian/contracts/agents";
import type { AgentFields as MarsAgentFields } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { AgentModelsField } from "./AgentModelsField";
import { AgentSkillsField, AgentSubagentsField } from "./AgentTokensField";
import { AgentToolsField } from "./AgentToolsField";
import { AlsoInThisFile } from "./AlsoInThisFile";
import { AGENT_OWNED_KEYS, type AnchoredFindings } from "./anchored-findings";
import { DefinitionRow, FieldFindings, UnaddressableRowNotice } from "./DefinitionRow";
import { DefinitionDescriptionInput, DefinitionNameInput } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { FieldChange } from "./field-write";
import type { WriteField } from "./use-field-write";

type RoleValue = "both" | "primary" | "subagent";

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

  const effectiveRole: RoleValue =
    fields.mode === "primary" ? "primary" : fields.mode === "subagent" ? "subagent" : "both";

  const handleRoleChange = (nextRole: RoleValue) => {
    if (held || !editable || nextRole === effectiveRole) return;
    const ok = write((latest) => {
      const changes: FieldChange[] = [
        { path: ["mode"], value: nextRole === "both" ? undefined : nextRole },
      ];
      if (
        (nextRole === "primary" || nextRole === "both") &&
        latest.frontmatter.some(([key, value]) => key === "user-invocable" && value === false)
      ) {
        changes.push({ path: ["user-invocable"], value: undefined });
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
        <div className="inline-flex max-w-full">
          <SegmentedTabs
            label={t`Role`}
            value={effectiveRole}
            onChange={handleRoleChange}
            options={[
              {
                value: "both",
                label: t`Both`,
                tooltip: t`You can start a chat with it, and other Agents can call it.`,
                disabled: !editable,
              },
              {
                value: "primary",
                label: t`Primary`,
                tooltip: t`Only you start chats with it.`,
                disabled: !editable,
              },
              {
                value: "subagent",
                label: t`Subagent`,
                tooltip: t`Only other Agents call it; not in the picker.`,
                disabled: !editable,
              },
            ]}
          />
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
        reading={reading}
        ownedKeys={AGENT_OWNED_KEYS}
        findings={findings.get("other")}
        flashed={flashedFields.has("other")}
        onRevealKey={onRevealKey}
      />
    </>
  );
}
