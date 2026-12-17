import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileStatus, AgentFiles, AgentFinding } from "@meridian/contracts/agents";
import type { AgentFields as MarsAgentFields } from "@meridian-flow/mars-schema";
import { ChevronDown, List, Plus } from "lucide-react";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { useOpenAgentFile } from "../agent-file-document";
import type { AnchoredFindings } from "./anchored-findings";
import {
  DefinitionPropertyRow,
  FieldFindings,
  PROPERTY_ICON_CLASS,
  UnaddressableRowNotice,
} from "./DefinitionRow";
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
  const bySlug = new Map<string, AgentFileStatus>();
  for (const file of files) {
    if (file.kind !== kind) continue;
    const existing = bySlug.get(file.slug);
    if (!existing || (file.level === "project" && existing.level === "user")) {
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

type TokenItem = {
  key: string;
  name: string;
  occurrence: number;
  findingKey: string;
  moveLabel?: string;
  onMove?: () => void;
  onRemove: () => void;
};

function TokenList({
  items,
  findings,
  filesBySlug,
  descriptions,
  editable,
  held,
  addLabel,
  pickerTitle,
  pickableEntries,
  className,
  onOpenFile,
  onAdd,
}: {
  items: readonly TokenItem[];
  findings: AnchoredFindings;
  filesBySlug: ReadonlyMap<string, AgentFileStatus>;
  descriptions: ReadonlyMap<string, string>;
  editable: boolean;
  held: boolean;
  addLabel: string;
  pickerTitle: string;
  pickableEntries: readonly PickableEntry[];
  className?: string;
  onOpenFile: (file: AgentFileStatus) => void;
  onAdd: (slug: string) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);

  const groupFindings: AgentFinding[] = [];
  const seenFindingKeys = new Set<string>();
  for (const item of items) {
    if (seenFindingKeys.has(item.findingKey)) continue;
    seenFindingKeys.add(item.findingKey);
    const matched = findings.get(item.findingKey);
    if (matched) groupFindings.push(...matched);
  }

  return (
    <div className={cn("min-w-0 flex-1", className)}>
      <div className="flex flex-wrap items-center gap-1">
        {items.map((item) => {
          const tokenFindings = findings.get(item.findingKey);
          const severity = tokenFindings?.some((f) => f.severity === "error")
            ? "error"
            : tokenFindings?.some((f) => f.severity === "warning")
              ? "warning"
              : null;
          const file = filesBySlug.get(item.name);
          const canOpen = Boolean(file);
          const description = descriptions.get(item.name);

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
            ...(item.moveLabel && item.onMove
              ? [
                  {
                    id: "move",
                    label: item.moveLabel,
                    onSelect: item.onMove,
                  },
                ]
              : []),
            {
              id: "remove",
              label: t`Remove`,
              tone: "destructive",
              separatorBefore: canOpen || Boolean(item.moveLabel),
              onSelect: item.onRemove,
            },
          ];

          return (
            <span
              key={item.key}
              data-token={item.name}
              className={cn(
                "inline-flex h-6 max-w-full items-center gap-0.5 rounded-md pl-2 text-xs leading-4 whitespace-nowrap max-md:h-9 max-md:pl-2.5 coarse:h-9 coarse:pl-2.5",
                editable ? "pr-0.5 max-md:pr-1 coarse:pr-1" : "pr-2 max-md:pr-2.5 coarse:pr-2.5",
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
                  className="focus-ring min-w-0 truncate rounded-sm hover:underline"
                >
                  {item.name}
                </button>
              ) : (
                <span title={description || undefined} className="min-w-0 truncate">
                  {item.name}
                </span>
              )}
              {editable ? (
                <ResponsiveActionMenu
                  title={item.name}
                  disabled={held}
                  items={menuItems}
                  trigger={
                    <button
                      type="button"
                      aria-label={t`${item.name}: more`}
                      className="focus-ring grid size-5 place-items-center rounded-sm text-muted-foreground hover:bg-ink-fill-strong hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 max-md:size-9 coarse:size-9"
                    >
                      <ChevronDown aria-hidden className="size-3" />
                    </button>
                  }
                />
              ) : null}
            </span>
          );
        })}

        {editable ? (
          <ResponsivePicker
            title={pickerTitle}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            trigger={
              <button
                type="button"
                disabled={held}
                className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:h-9 max-md:px-2 coarse:h-9 coarse:px-2"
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
        ) : null}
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
  labelDescription,
  loadDescription,
  availableDescription,
  reading,
  filesQuery,
  findings,
  editable,
  held,
  onRemove,
  flashed,
  write,
}: {
  projectId: string;
  labelDescription?: string;
  loadDescription?: string;
  availableDescription?: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  onRemove?: () => void;
  flashed: boolean;
  write: WriteField;
}) {
  const fields = reading.fields as MarsAgentFields;
  const openAgentFile = useOpenAgentFile(projectId);
  const [unaddressable, setUnaddressable] = useState(false);

  // Fetch saved skill descriptions from the project's available skills catalog.
  const availableSkillsQuery = useSelectionAvailableSkills(true, projectId);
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
    openAgentFile(file.level, file.path);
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

  const loadItems: TokenItem[] = keyNames(fields.skills.load).map(({ name, occurrence, key }) => ({
    key: `load:${key}`,
    name,
    occurrence,
    findingKey: `skills.load:${name}`,
    moveLabel: t`Move to available`,
    onMove: () => moveSkill("load", name, occurrence),
    onRemove: () => removeSkill("load", name, occurrence),
  }));

  const availableItems: TokenItem[] = keyNames(fields.skills.available).map(
    ({ name, occurrence, key }) => ({
      key: `available:${key}`,
      name,
      occurrence,
      findingKey: `skills.available:${name}`,
      moveLabel: t`Move to load`,
      onMove: () => moveSkill("available", name, occurrence),
      onRemove: () => removeSkill("available", name, occurrence),
    }),
  );

  const skillLines: readonly {
    bucket: "load" | "available";
    items: readonly TokenItem[];
    description?: string;
  }[] = [
    { bucket: "load", items: loadItems, description: loadDescription },
    { bucket: "available", items: availableItems, description: availableDescription },
  ];

  const fieldFindings = findings.get("field:skills");
  const allFindings: AgentFinding[] = [
    ...(fieldFindings ?? []),
    ...fields.skills.load.flatMap((name) => findings.get(`skills.load:${name}`) ?? []),
    ...fields.skills.available.flatMap((name) => findings.get(`skills.available:${name}`) ?? []),
  ];

  return (
    <DefinitionPropertyRow
      icon={<List aria-hidden className={PROPERTY_ICON_CLASS} />}
      label={<Trans>Skills</Trans>}
      labelDescription={labelDescription}
      fieldId="skills"
      interactive={editable}
      findings={fieldFindings}
      badgeFindings={allFindings}
      flashed={flashed}
      onRemove={onRemove}
      removeLabel={t`Remove skills`}
      removeDisabled={held}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1 px-2">
        {skillLines.map(({ bucket, items, description }) => {
          const subLabel = (
            <span className="flex min-h-6 items-center py-1 text-xs leading-4 text-muted-foreground max-md:min-h-9">
              {bucket}
            </span>
          );
          return (
            <div
              key={bucket}
              data-skills-bucket={bucket}
              className="grid grid-cols-[3.75rem_minmax(0,1fr)] items-start gap-x-2"
            >
              {description ? (
                <Tooltip>
                  <TooltipTrigger asChild>{subLabel}</TooltipTrigger>
                  <TooltipContent side="top" align="start" className="max-w-64">
                    {description}
                  </TooltipContent>
                </Tooltip>
              ) : (
                subLabel
              )}
              <TokenList
                items={items}
                findings={findings}
                filesBySlug={filesBySlug}
                descriptions={descriptions}
                editable={editable}
                held={held}
                addLabel={t`Add skill`}
                pickerTitle={t`Add skill`}
                pickableEntries={pickableSkills}
                onOpenFile={openFile}
                onAdd={(skillSlug) => addSkill(bucket, skillSlug)}
              />
            </div>
          );
        })}
        {unaddressable ? <UnaddressableRowNotice /> : null}
      </div>
    </DefinitionPropertyRow>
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
  labelDescription,
  onRemove,
  flashed,
  write,
}: {
  projectId: string;
  slug: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  labelDescription?: string;
  onRemove?: () => void;
  flashed: boolean;
  write: WriteField;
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
    openAgentFile(file.level, file.path);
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

  const fieldFindings = findings.get("field:subagents");
  const allFindings: AgentFinding[] = [
    ...(fieldFindings ?? []),
    ...fields.subagents.flatMap((name) => findings.get(`subagents:${name}`) ?? []),
  ];

  const tokenItems: TokenItem[] = keyNames(fields.subagents).map(({ name, occurrence, key }) => ({
    key,
    name,
    occurrence,
    findingKey: `subagents:${name}`,
    onRemove: () => removeAgent(name, occurrence),
  }));

  return (
    <DefinitionPropertyRow
      icon={<List aria-hidden className={PROPERTY_ICON_CLASS} />}
      label={<Trans>Can call</Trans>}
      labelDescription={labelDescription}
      fieldId="subagents"
      interactive={editable}
      findings={fieldFindings}
      badgeFindings={allFindings}
      flashed={flashed}
      onRemove={onRemove}
      removeLabel={t`Remove can call`}
      removeDisabled={held}
    >
      <div className="min-w-0 flex-1">
        <TokenList
          items={tokenItems}
          findings={findings}
          filesBySlug={filesBySlug}
          descriptions={descriptions}
          editable={editable}
          held={held}
          addLabel={t`Add Agent`}
          pickerTitle={t`Add Agent`}
          pickableEntries={pickableAgents}
          className="px-2"
          onOpenFile={openFile}
          onAdd={addAgent}
        />
        {unaddressable ? <UnaddressableRowNotice /> : null}
      </div>
    </DefinitionPropertyRow>
  );
}
