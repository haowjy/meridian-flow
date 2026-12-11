import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileStatus, AgentFiles, AgentFinding } from "@meridian/contracts/agents";
import type { AgentFields as MarsAgentFields } from "@meridian-flow/mars-schema";
import { ChevronDown, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useSelectionAvailableSkills } from "@/client/query/useAvailableSkills";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { LabelNote } from "@/components/ui/marks";
import {
  type ActionMenuItem,
  ResponsiveActionMenu,
  ResponsivePicker,
} from "@/components/ui/responsive-menu";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { useOpenAgentFile } from "../agent-file-document";
import type { AnchoredFindings } from "./anchored-findings";
import { DefinitionRow, FieldFindings, UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

type PickableEntry = {
  slug: string;
  description?: string;
  unsaved: boolean;
  file: AgentFileStatus;
};

function deduplicateFiles(
  files: readonly AgentFileStatus[],
  kind: "skill" | "agent",
): Map<string, AgentFileStatus> {
  // Project level shadows user level; builtin is lowest.
  const rank = (level: AgentFileStatus["level"]) =>
    level === "project" ? 2 : level === "user" ? 1 : 0;
  const bySlug = new Map<string, AgentFileStatus>();
  for (const file of files) {
    if (file.kind !== kind) continue;
    const existing = bySlug.get(file.slug);
    if (!existing || rank(file.level) > rank(existing.level)) {
      bySlug.set(file.slug, file);
    }
  }
  return bySlug;
}

function keyNames(names: readonly string[]): { name: string; occurrence: number; key: string }[] {
  const counts = new Map<string, number>();
  return names.map((name) => {
    const occurrence = counts.get(name) ?? 0;
    counts.set(name, occurrence + 1);
    return { name, occurrence, key: `${name}#${occurrence}` };
  });
}

function removeNameAtOccurrence(
  names: readonly string[],
  name: string,
  occurrence: number,
): string[] {
  let seen = 0;
  return names.filter((item) => {
    if (item !== name) return true;
    const match = seen === occurrence;
    seen += 1;
    return !match;
  });
}

function TokenList({
  names,
  findingPrefix,
  findings,
  filesBySlug,
  descriptions,
  editable,
  held,
  addLabel,
  pickerTitle,
  pickableEntries,
  moveLabel,
  onOpenFile,
  onAdd,
  onMove,
  onRemove,
}: {
  names: readonly string[];
  findingPrefix: string;
  findings: AnchoredFindings;
  filesBySlug: ReadonlyMap<string, AgentFileStatus>;
  descriptions: ReadonlyMap<string, string>;
  editable: boolean;
  held: boolean;
  addLabel: string;
  pickerTitle: string;
  pickableEntries: readonly PickableEntry[];
  moveLabel?: string;
  onOpenFile: (file: AgentFileStatus) => void;
  onAdd: (slug: string) => void;
  onMove?: (name: string, occurrence: number) => void;
  onRemove: (name: string, occurrence: number) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const keyed = keyNames(names);

  const groupFindings: AgentFinding[] = [];
  const seenFindingNames = new Set<string>();
  for (const { name } of keyed) {
    if (seenFindingNames.has(name)) continue;
    seenFindingNames.add(name);
    const matched = findings.get(`${findingPrefix}:${name}`);
    if (matched) groupFindings.push(...matched);
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1 pt-0.5">
        {keyed.map(({ name, occurrence, key }) => {
          const tokenFindings = findings.get(`${findingPrefix}:${name}`);
          const severity = tokenFindings?.some((f) => f.severity === "error")
            ? "error"
            : tokenFindings?.some((f) => f.severity === "warning")
              ? "warning"
              : null;
          const file = filesBySlug.get(name);
          const canOpen = Boolean(file && file.level !== "builtin");
          const description = descriptions.get(name);

          const menuItems: ActionMenuItem[] = [
            ...(canOpen && file
              ? [
                  {
                    id: "open",
                    label: t`Open file`,
                    onSelect: () => onOpenFile(file),
                  },
                ]
              : []),
            ...(moveLabel && onMove
              ? [
                  {
                    id: "move",
                    label: moveLabel,
                    onSelect: () => onMove(name, occurrence),
                  },
                ]
              : []),
            {
              id: "remove",
              label: t`Remove`,
              tone: "destructive",
              separatorBefore: canOpen || Boolean(moveLabel),
              onSelect: () => onRemove(name, occurrence),
            },
          ];

          return (
            <span
              key={key}
              data-token={name}
              className={cn(
                "inline-flex h-6 items-center gap-0.5 rounded-md pl-2 pr-0.5 text-[0.8125rem] max-md:min-h-11 max-md:pl-3 max-md:pr-1 coarse:min-h-11 coarse:pl-3 coarse:pr-1",
                severity === "error"
                  ? "bg-destructive-tint text-destructive ring-1 ring-inset ring-destructive-border"
                  : severity === "warning"
                    ? "bg-warning-tint text-warning-ink"
                    : "bg-ink-fill text-foreground",
              )}
            >
              {canOpen && file ? (
                <button
                  type="button"
                  title={description || undefined}
                  onClick={() => onOpenFile(file)}
                  className="focus-ring rounded-xs hover:underline"
                >
                  {name}
                </button>
              ) : (
                <span title={description || undefined}>{name}</span>
              )}
              <ResponsiveActionMenu
                title={name}
                disabled={!editable || held}
                items={menuItems}
                trigger={
                  <button
                    type="button"
                    disabled={!editable}
                    aria-label={t`${name}: more`}
                    className="focus-ring grid size-5 place-items-center rounded-xs text-muted-foreground hover:bg-ink-fill-strong hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 max-md:size-9 coarse:size-9"
                  >
                    <ChevronDown aria-hidden className="size-3" />
                  </button>
                }
              />
            </span>
          );
        })}

        <ResponsivePicker
          title={pickerTitle}
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          trigger={
            <button
              type="button"
              disabled={!editable || held}
              className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11 max-md:px-2.5 coarse:min-h-11 coarse:px-2.5"
            >
              <Plus aria-hidden className="size-3" />
              <span>{addLabel}</span>
            </button>
          }
        >
          {pickableEntries.length === 0 ? (
            <ListLine density="menu">
              <Trans>Everything here is already listed.</Trans>
            </ListLine>
          ) : (
            <ul className="flex flex-col">
              {pickableEntries.map((entry) => (
                <li key={entry.slug}>
                  <ListRow
                    density="menu"
                    title={entry.slug}
                    detail={entry.description || undefined}
                    trailing={entry.unsaved ? <LabelNote>{t`Unsaved`}</LabelNote> : undefined}
                    onOpen={() => {
                      setPickerOpen(false);
                      onAdd(entry.slug);
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </ResponsivePicker>
      </div>
      <FieldFindings findings={groupFindings} />
    </div>
  );
}

function writeSkillsChanges(
  reading: ReadableDefinitionReading,
  nextLoad: string[],
  nextAvailable: string[],
  changedBuckets: readonly ("load" | "available")[],
): PropertyChange[] {
  const rawSkills = reading.frontmatter.find(([key]) => key === "skills")?.[1];
  const isMapShape =
    rawSkills !== null &&
    rawSkills !== undefined &&
    typeof rawSkills === "object" &&
    !Array.isArray(rawSkills);

  if (!isMapShape) {
    return [{ kind: "set", path: ["skills"], value: { load: nextLoad, available: nextAvailable } }];
  }

  return changedBuckets.map((bucket) => ({
    kind: "set",
    path: ["skills", bucket],
    value: bucket === "load" ? nextLoad : nextAvailable,
  }));
}

export function AgentSkillsField({
  projectId,
  reading,
  filesQuery,
  findings,
  editable,
  held,
  flashed,
  write,
  onRevealKey,
}: {
  projectId: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  flashed: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const fields = reading.fields as MarsAgentFields;
  const openAgentFile = useOpenAgentFile(projectId);
  const [unaddressable, setUnaddressable] = useState(false);

  // Fetch saved skill descriptions from the project's available skills catalog.
  const availableSkillsQuery = useSelectionAvailableSkills(
    { slug: "", definitionRevisionId: "" },
    projectId,
  );
  const descriptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const skill of availableSkillsQuery.skills ?? []) {
      if (skill.description) map.set(skill.name, skill.description);
    }
    return map;
  }, [availableSkillsQuery.skills]);

  const filesBySlug = useMemo(
    () => deduplicateFiles(filesQuery?.files ?? [], "skill"),
    [filesQuery?.files],
  );

  const taken = new Set([...fields.skills.load, ...fields.skills.available]);
  const pickableSkills = useMemo<PickableEntry[]>(
    () =>
      [...filesBySlug.values()]
        .filter((file) => !taken.has(file.slug))
        .sort((a, b) => a.slug.localeCompare(b.slug))
        .map((file) => ({
          slug: file.slug,
          description: descriptions.get(file.slug),
          unsaved: !file.saved,
          file,
        })),
    [descriptions, filesBySlug, fields.skills.available, fields.skills.load],
  );

  const openFile = (file: AgentFileStatus) => {
    if (file.level !== "builtin") openAgentFile(file.level, file.path);
  };

  const addSkill = (bucket: "load" | "available", skillSlug: string) => {
    if (held || !editable) return;
    const ok = write((latest) => {
      const latestSkills = (latest.fields as MarsAgentFields).skills;
      const nextLoad =
        bucket === "load" && !latestSkills.load.includes(skillSlug)
          ? [...latestSkills.load, skillSlug]
          : [...latestSkills.load];
      const nextAvailable =
        bucket === "available" && !latestSkills.available.includes(skillSlug)
          ? [...latestSkills.available, skillSlug]
          : [...latestSkills.available];
      return writeSkillsChanges(latest, nextLoad, nextAvailable, [bucket]);
    });
    setUnaddressable(!ok);
  };

  const removeSkill = (bucket: "load" | "available", name: string, occurrence: number) => {
    if (held || !editable) return;
    const ok = write((latest) => {
      const latestSkills = (latest.fields as MarsAgentFields).skills;
      const nextLoad =
        bucket === "load"
          ? removeNameAtOccurrence(latestSkills.load, name, occurrence)
          : [...latestSkills.load];
      const nextAvailable =
        bucket === "available"
          ? removeNameAtOccurrence(latestSkills.available, name, occurrence)
          : [...latestSkills.available];
      return writeSkillsChanges(latest, nextLoad, nextAvailable, [bucket]);
    });
    setUnaddressable(!ok);
  };

  const moveSkill = (from: "load" | "available", name: string, occurrence: number) => {
    if (held || !editable) return;
    const ok = write((latest) => {
      const latestSkills = (latest.fields as MarsAgentFields).skills;
      const nextLoad =
        from === "load"
          ? removeNameAtOccurrence(latestSkills.load, name, occurrence)
          : latestSkills.load.includes(name)
            ? [...latestSkills.load]
            : [...latestSkills.load, name];
      const nextAvailable =
        from === "available"
          ? removeNameAtOccurrence(latestSkills.available, name, occurrence)
          : latestSkills.available.includes(name)
            ? [...latestSkills.available]
            : [...latestSkills.available, name];
      return writeSkillsChanges(latest, nextLoad, nextAvailable, ["load", "available"]);
    });
    setUnaddressable(!ok);
  };

  return (
    <DefinitionRow label={<Trans>Skills</Trans>} fieldId="skills" flashed={flashed}>
      <div>
        <div className="mt-1 mb-0.5 text-xs text-muted-foreground">
          <Trans>Loaded at the start</Trans>
        </div>
        <TokenList
          names={fields.skills.load}
          findingPrefix="skills.load"
          findings={findings}
          filesBySlug={filesBySlug}
          descriptions={descriptions}
          editable={editable}
          held={held}
          addLabel={t`Add skill`}
          pickerTitle={t`Add skill`}
          pickableEntries={pickableSkills}
          moveLabel={t`Move to Available`}
          onOpenFile={openFile}
          onAdd={(skillSlug) => addSkill("load", skillSlug)}
          onMove={(name, occ) => moveSkill("load", name, occ)}
          onRemove={(name, occ) => removeSkill("load", name, occ)}
        />

        <div className="mt-2 mb-0.5 text-xs text-muted-foreground">
          <Trans>Available</Trans>
        </div>
        <TokenList
          names={fields.skills.available}
          findingPrefix="skills.available"
          findings={findings}
          filesBySlug={filesBySlug}
          descriptions={descriptions}
          editable={editable}
          held={held}
          addLabel={t`Add skill`}
          pickerTitle={t`Add skill`}
          pickableEntries={pickableSkills}
          moveLabel={t`Move to Loaded at the start`}
          onOpenFile={openFile}
          onAdd={(skillSlug) => addSkill("available", skillSlug)}
          onMove={(name, occ) => moveSkill("available", name, occ)}
          onRemove={(name, occ) => removeSkill("available", name, occ)}
        />

        {unaddressable ? <UnaddressableRowNotice onReveal={() => onRevealKey("skills")} /> : null}
        <FieldFindings findings={findings.get("field:skills")} />
      </div>
    </DefinitionRow>
  );
}

export function AgentSubagentsField({
  projectId,
  slug,
  reading,
  filesQuery,
  findings,
  editable,
  held,
  flashed,
  write,
  onRevealKey,
}: {
  projectId: string;
  slug: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  flashed: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const fields = reading.fields as MarsAgentFields;
  const openAgentFile = useOpenAgentFile(projectId);
  const catalog = useAgentCatalog(true, projectId);
  const [unaddressable, setUnaddressable] = useState(false);

  const descriptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of catalog.agents ?? []) {
      if (agent.description) map.set(agent.slug, agent.description);
    }
    return map;
  }, [catalog.agents]);

  const filesBySlug = useMemo(
    () => deduplicateFiles(filesQuery?.files ?? [], "agent"),
    [filesQuery?.files],
  );

  const taken = new Set(fields.subagents);
  const pickableAgents = useMemo<PickableEntry[]>(
    () =>
      [...filesBySlug.values()]
        .filter((file) => file.slug !== slug && !taken.has(file.slug))
        .sort((a, b) => a.slug.localeCompare(b.slug))
        .map((file) => ({
          slug: file.slug,
          description: descriptions.get(file.slug),
          unsaved: !file.saved,
          file,
        })),
    [descriptions, filesBySlug, fields.subagents, slug],
  );

  const openFile = (file: AgentFileStatus) => {
    if (file.level !== "builtin") openAgentFile(file.level, file.path);
  };

  const addAgent = (agentSlug: string) => {
    if (held || !editable) return;
    const ok = write((latest) => {
      const current = (latest.fields as MarsAgentFields).subagents;
      if (current.includes(agentSlug)) return [];
      return [{ kind: "set", path: ["subagents"], value: [...current, agentSlug] }];
    });
    setUnaddressable(!ok);
  };

  const removeAgent = (name: string, occurrence: number) => {
    if (held || !editable) return;
    const ok = write((latest) => {
      const current = (latest.fields as MarsAgentFields).subagents;
      const next = removeNameAtOccurrence(current, name, occurrence);
      return [
        next.length > 0
          ? { kind: "set", path: ["subagents"], value: next }
          : { kind: "remove", path: ["subagents"] },
      ];
    });
    setUnaddressable(!ok);
  };

  return (
    <DefinitionRow label={<Trans>Can call</Trans>} fieldId="subagents" flashed={flashed}>
      <TokenList
        names={fields.subagents}
        findingPrefix="subagents"
        findings={findings}
        filesBySlug={filesBySlug}
        descriptions={descriptions}
        editable={editable}
        held={held}
        addLabel={t`Add Agent`}
        pickerTitle={t`Add Agent`}
        pickableEntries={pickableAgents}
        onOpenFile={openFile}
        onAdd={addAgent}
        onRemove={removeAgent}
      />
      {unaddressable ? <UnaddressableRowNotice onReveal={() => onRevealKey("subagents")} /> : null}
      <FieldFindings findings={findings.get("field:subagents")} />
    </DefinitionRow>
  );
}
