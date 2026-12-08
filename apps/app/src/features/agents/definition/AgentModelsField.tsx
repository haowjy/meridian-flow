import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ModelList, ModelOption } from "@meridian/contracts/protocol";
import type {
  JsonValue,
  AgentFields as MarsAgentFields,
  ModelEntry,
} from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { AlertTriangle, ChevronDown, Plus } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { useModelOptions } from "@/client/query/useModelOptions";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { DisclosureMark } from "@/components/ui/marks";
import {
  type ActionMenuItem,
  ResponsiveActionMenu,
  ResponsivePicker,
} from "@/components/ui/responsive-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSyncedTextField } from "@/core/properties/use-synced-text-field";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { reasoningName } from "../AgentPicker";
import { ModelMark } from "../ModelMark";
import type { AnchoredFindings } from "./anchored-findings";
import { DefinitionRow, FieldFindings, UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

const DEFAULT_EFFORT_SENTINEL = "__default__";

type NormalizedModelEntry = Record<string, JsonValue | undefined> & {
  model: string;
  effort?: string;
  "no-fallback"?: boolean;
  when?: string;
};

type KeyedModelEntry = {
  entry: NormalizedModelEntry;
  occurrence: number;
  rowKey: string;
};

function readModelEntries(reading: ReadableDefinitionReading): NormalizedModelEntry[] {
  const fields = reading.fields as Omit<MarsAgentFields, "models"> & {
    models?: (string | ModelEntry)[];
  };
  if (fields.models !== undefined) {
    return fields.models.map((item) =>
      typeof item === "string" ? { model: item } : { ...(item as NormalizedModelEntry) },
    );
  }
  if (fields.model) return [{ model: fields.model }];
  return [];
}

function keyModelEntries(entries: readonly NormalizedModelEntry[]): KeyedModelEntry[] {
  const counts = new Map<string, number>();
  return entries.map((entry) => {
    const occurrence = counts.get(entry.model) ?? 0;
    counts.set(entry.model, occurrence + 1);
    return { entry, occurrence, rowKey: `${entry.model}#${occurrence}` };
  });
}

function findEntryIndex(
  entries: readonly NormalizedModelEntry[],
  model: string,
  occurrence: number,
): number {
  let seen = 0;
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].model === model) {
      if (seen === occurrence) return i;
      seen += 1;
    }
  }
  return -1;
}

function serializeModelEntries(entries: readonly NormalizedModelEntry[]): JsonValue[] {
  return entries.map((entry) => {
    const cleaned: Record<string, JsonValue> = {};
    let extraCount = 0;
    for (const [key, value] of Object.entries(entry)) {
      if (value === undefined) continue;
      cleaned[key] = value;
      if (key !== "model") extraCount += 1;
    }
    return extraCount === 0 ? entry.model : cleaned;
  });
}

function buildModelsWriteChanges(
  reading: ReadableDefinitionReading,
  nextEntries: readonly NormalizedModelEntry[],
): PropertyChange[] {
  const hasLoneModel = reading.frontmatter.some(([key]) => key === "model");
  const serialized = serializeModelEntries(nextEntries);
  const modelsChange: PropertyChange =
    serialized.length > 0
      ? { kind: "set", path: ["models"], value: serialized }
      : { kind: "remove", path: ["models"] };
  return hasLoneModel ? [modelsChange, { kind: "remove", path: ["model"] }] : [modelsChange];
}

function resolveModelOption(
  written: string,
  modelList: ModelList | undefined,
): { option: ModelOption | undefined; offered: boolean; detail: string | null } {
  if (!modelList) return { option: undefined, offered: true, detail: null };
  const resolvedId = modelList.aliases[written] ?? written;
  const option = modelList.models.find((item) => item.id === resolvedId);
  if (!option?.available) {
    return { option, offered: false, detail: t`Not offered in Flow` };
  }
  const detail = written !== option.id ? option.id : option.name !== written ? option.name : null;
  return { option, offered: true, detail };
}

function preferredWrittenName(option: ModelOption, aliases: Record<string, string>): string {
  return aliases[option.name] === option.id ? option.name : option.id;
}

export function AgentModelsField({
  editor,
  reading,
  findings,
  editable,
  held,
  modelsFlashed,
  effortFlashed,
  write,
  onRevealKey,
}: {
  editor: Editor;
  reading: ReadableDefinitionReading;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  modelsFlashed: boolean;
  effortFlashed: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const fields = reading.fields as MarsAgentFields;
  const modelQuery = useModelOptions(true);
  const modelList = modelQuery.data;
  const entries = readModelEntries(reading);
  const keyed = keyModelEntries(entries);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [experimentalOpen, setExperimentalOpen] = useState(false);
  const [modelsUnaddressable, setModelsUnaddressable] = useState(false);
  const [effortUnaddressable, setEffortUnaddressable] = useState(false);
  const [showReasoningRow, setShowReasoningRow] = useState(false);
  const [pendingFocusWhenKey, setPendingFocusWhenKey] = useState<string | null>(null);
  const reasoningSelectRef = useRef<HTMLButtonElement | null>(null);
  const reasoningId = useId();
  const experimentalNoteId = useId();

  const agentEffort = fields.effort;
  const hasAgentEffort = agentEffort !== null && agentEffort !== "auto";
  const showReasoning = agentEffort !== null || showReasoningRow;

  const mutateModels = useCallback(
    (
      updater: (current: NormalizedModelEntry[]) => NormalizedModelEntry[] | null,
      discrete = true,
    ): boolean => {
      if (held || !editable) return false;
      const ok = write(
        (latest) => {
          const current = readModelEntries(latest);
          const next = updater(current);
          if (!next) return [];
          return buildModelsWriteChanges(latest, next);
        },
        { discrete },
      );
      setModelsUnaddressable(!ok);
      return ok;
    },
    [editable, held, write],
  );

  const existingIds = new Set(
    entries.map((entry) => modelList?.aliases[entry.model] ?? entry.model),
  );
  const availableModels = (modelList?.models ?? []).filter(
    (option) =>
      option.available &&
      option.newest &&
      !existingIds.has(option.id) &&
      !entries.some((entry) => entry.model === option.name || entry.model === option.id),
  );
  const primaryModels = availableModels.filter((option) => option.tier === "primary");
  const experimentalModels = availableModels.filter((option) => option.tier === "experimental");

  const modelsFieldFindings = [
    ...(findings.get("field:models") ?? []),
    ...(findings.get("field:model") ?? []),
  ];

  const handleAgentEffortChange = (nextValue: string) => {
    if (held || !editable) return;
    if (!nextValue) {
      const ok = write([{ kind: "remove", path: ["effort"] }]);
      setEffortUnaddressable(!ok);
      if (ok) setShowReasoningRow(false);
      return;
    }
    const ok = write([{ kind: "set", path: ["effort"], value: nextValue }]);
    setEffortUnaddressable(!ok);
  };

  const renderPickerOption = (option: ModelOption) => (
    <li key={option.id}>
      <ListRow
        density="menu"
        leading={<ModelMark maker={option.maker} />}
        title={option.name}
        detail={option.id !== option.name ? option.id : undefined}
        onOpen={() => {
          const name = preferredWrittenName(option, modelList?.aliases ?? {});
          setPickerOpen(false);
          mutateModels((current) => [...current, { model: name }]);
        }}
      />
    </li>
  );

  const reasoningLevels = modelList?.reasoningLevels ?? [
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ];
  const agentEffortValue = !agentEffort || agentEffort === "auto" ? "" : agentEffort;

  return (
    <>
      <DefinitionRow label={<Trans>Models</Trans>} fieldId="models" flashed={modelsFlashed}>
        <div className="flex flex-col">
          {keyed.map(({ entry, occurrence, rowKey }, index) => {
            const resolved = resolveModelOption(entry.model, modelList);
            const efforts = resolved.option?.efforts ?? [];
            const canEditEffort = editable && !held && resolved.offered && efforts.length > 0;
            const currentEffort = entry.effort ?? "";
            const hasUnknownEffort =
              Boolean(currentEffort) &&
              currentEffort !== "auto" &&
              !efforts.includes(currentEffort);

            const menuItems: ActionMenuItem[] = [
              ...(index > 0
                ? [
                    {
                      id: "default",
                      label: t`Make it the default`,
                      onSelect: () =>
                        mutateModels((current) => {
                          const idx = findEntryIndex(current, entry.model, occurrence);
                          if (idx <= 0) return null;
                          const next = [...current];
                          const [moved] = next.splice(idx, 1);
                          next.unshift(moved);
                          return next;
                        }),
                    },
                    {
                      id: "up",
                      label: t`Move up`,
                      onSelect: () =>
                        mutateModels((current) => {
                          const idx = findEntryIndex(current, entry.model, occurrence);
                          if (idx <= 0) return null;
                          const next = [...current];
                          [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                          return next;
                        }),
                    },
                  ]
                : []),
              ...(index < keyed.length - 1
                ? [
                    {
                      id: "down",
                      label: t`Move down`,
                      onSelect: () =>
                        mutateModels((current) => {
                          const idx = findEntryIndex(current, entry.model, occurrence);
                          if (idx < 0 || idx >= current.length - 1) return null;
                          const next = [...current];
                          [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                          return next;
                        }),
                    },
                  ]
                : []),
              {
                id: "no-fallback",
                label: entry["no-fallback"]
                  ? t`Use in the normal order`
                  : t`Use only when asked for`,
                detail: entry["no-fallback"]
                  ? undefined
                  : t`Skipped unless a chat or caller names it`,
                onSelect: () =>
                  mutateModels((current) => {
                    const idx = findEntryIndex(current, entry.model, occurrence);
                    if (idx < 0) return null;
                    const next = [...current];
                    const copy = { ...next[idx] };
                    if (copy["no-fallback"]) delete copy["no-fallback"];
                    else copy["no-fallback"] = true;
                    next[idx] = copy;
                    return next;
                  }),
              },
              {
                id: "when",
                label: "when" in entry ? t`Remove “Use when”` : t`Use when…`,
                detail:
                  "when" in entry
                    ? undefined
                    : t`A line that tells a caller when to pick this model`,
                onSelect: () => {
                  const adding = !("when" in entry);
                  const ok = mutateModels((current) => {
                    const idx = findEntryIndex(current, entry.model, occurrence);
                    if (idx < 0) return null;
                    const next = [...current];
                    const copy = { ...next[idx] };
                    if ("when" in copy) delete copy.when;
                    else copy.when = "";
                    next[idx] = copy;
                    return next;
                  });
                  if (ok && adding) setPendingFocusWhenKey(rowKey);
                },
              },
              {
                id: "remove",
                label: t`Remove`,
                tone: "destructive",
                separatorBefore: true,
                onSelect: () =>
                  mutateModels((current) => {
                    const idx = findEntryIndex(current, entry.model, occurrence);
                    if (idx < 0) return null;
                    const next = [...current];
                    next.splice(idx, 1);
                    return next;
                  }),
              },
            ];

            const rowFindings = occurrence === 0 ? findings.get(`model:${entry.model}`) : undefined;

            return (
              <div key={rowKey} data-model-row={entry.model}>
                <div className="grid min-h-8 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 py-0.5 max-md:min-h-11 coarse:min-h-11">
                  <div className="flex min-w-0 items-center gap-2 overflow-hidden">
                    <span
                      className={cn(
                        "flex shrink-0 items-center",
                        resolved.offered ? "text-foreground" : "text-muted-foreground opacity-60",
                      )}
                    >
                      <ModelMark maker={resolved.option?.maker ?? null} />
                    </span>
                    <div className="flex min-w-0 items-baseline gap-2 overflow-hidden whitespace-nowrap">
                      <span
                        className={cn(
                          "shrink-0 text-[0.8125rem]",
                          resolved.offered
                            ? "font-medium text-foreground"
                            : "font-normal text-muted-foreground",
                        )}
                      >
                        {entry.model}
                      </span>
                      {resolved.detail ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {resolved.detail}
                        </span>
                      ) : null}
                      {index === 0 ? (
                        <span className="shrink-0 rounded-full border border-border-subtle px-1.5 text-[0.6875rem] leading-4 text-muted-foreground">
                          <Trans>Default</Trans>
                        </span>
                      ) : null}
                      {entry["no-fallback"] ? (
                        <span className="shrink-0 rounded-full border border-border-subtle px-1.5 text-[0.6875rem] leading-4 text-muted-foreground">
                          <Trans>Only when asked for</Trans>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <Select
                    value={currentEffort || DEFAULT_EFFORT_SENTINEL}
                    disabled={!canEditEffort}
                    onValueChange={(nextValue) => {
                      const nextEffort = nextValue === DEFAULT_EFFORT_SENTINEL ? "" : nextValue;
                      mutateModels((current) => {
                        const idx = findEntryIndex(current, entry.model, occurrence);
                        if (idx < 0) return null;
                        const next = [...current];
                        const copy = { ...next[idx] };
                        if (nextEffort) copy.effort = nextEffort;
                        else delete copy.effort;
                        next[idx] = copy;
                        return next;
                      });
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={t`Reasoning for ${entry.model}`}
                      className="max-w-36 gap-1.5 border-border-subtle px-2 py-0 text-xs text-muted-foreground data-[size=sm]:h-6 max-md:data-[size=sm]:h-11 coarse:data-[size=sm]:h-11 [&_svg:not([class*='size-'])]:size-3.5"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end">
                      <SelectItem value={DEFAULT_EFFORT_SENTINEL}>
                        {hasAgentEffort ? t`Same as the Agent` : t`The model's own`}
                      </SelectItem>
                      {hasAgentEffort || currentEffort === "auto" ? (
                        <SelectItem value="auto">{t`The model's own`}</SelectItem>
                      ) : null}
                      {efforts.map((level) => (
                        <SelectItem key={level} value={level}>
                          {reasoningName(level)}
                        </SelectItem>
                      ))}
                      {hasUnknownEffort ? (
                        <SelectItem value={currentEffort}>{currentEffort}</SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>

                  <ResponsiveActionMenu
                    title={entry.model}
                    disabled={!editable || held}
                    items={menuItems}
                    trigger={
                      <button
                        type="button"
                        disabled={!editable}
                        aria-label={t`${entry.model}: more`}
                        className="focus-ring grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 max-md:size-11 coarse:size-11"
                      >
                        <ChevronDown aria-hidden className="size-3.5" />
                      </button>
                    }
                  />
                </div>

                {"when" in entry ? (
                  <ModelWhenInput
                    editor={editor}
                    model={entry.model}
                    occurrence={occurrence}
                    value={typeof entry.when === "string" ? entry.when : ""}
                    editable={editable}
                    held={held}
                    autoFocus={pendingFocusWhenKey === rowKey}
                    onAutoFocused={() => setPendingFocusWhenKey(null)}
                    write={write}
                    onUnaddressable={setModelsUnaddressable}
                  />
                ) : null}

                <FieldFindings findings={rowFindings} className="mb-1 pl-6" />
              </div>
            );
          })}
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-1">
          <ResponsivePicker
            title={t`Add model`}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            trigger={
              <button
                type="button"
                disabled={!editable || held}
                className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11 max-md:px-2.5 coarse:min-h-11 coarse:px-2.5"
              >
                <Plus aria-hidden className="size-3" />
                <span>
                  <Trans>Add model</Trans>
                </span>
              </button>
            }
          >
            {modelQuery.isError ? (
              <InlineErrorRow
                message={t`Couldn't load models.`}
                onRetry={() => void modelQuery.refetch()}
              />
            ) : !modelList ? (
              <ListLine density="menu" status>
                <Trans>Loading models…</Trans>
              </ListLine>
            ) : primaryModels.length === 0 && experimentalModels.length === 0 ? (
              <ListLine density="menu">
                <Trans>Everything offered is already listed.</Trans>
              </ListLine>
            ) : (
              <>
                <ul className="flex flex-col">{primaryModels.map(renderPickerOption)}</ul>
                {experimentalModels.length > 0 ? (
                  <>
                    <div className="pt-1">
                      <ListRow
                        density="menu"
                        leading={<DisclosureMark open={experimentalOpen} />}
                        title={
                          <span className="text-muted-foreground">
                            <Trans>Experimental</Trans>
                          </span>
                        }
                        trailing={
                          experimentalOpen ? (
                            <span
                              id={experimentalNoteId}
                              className="flex shrink-0 items-center gap-1 rounded bg-warning-tint px-1.5 py-0.5 text-[11px] text-warning-ink"
                            >
                              <AlertTriangle aria-hidden className="size-3 shrink-0" />
                              <span>
                                <Trans>Less tested, less reliable</Trans>
                              </span>
                            </span>
                          ) : undefined
                        }
                        controlProps={{ "aria-expanded": experimentalOpen }}
                        describedBy={experimentalOpen ? experimentalNoteId : undefined}
                        onOpen={() => setExperimentalOpen((open) => !open)}
                      />
                    </div>
                    {experimentalOpen ? (
                      <ul className="flex flex-col">
                        {experimentalModels.map(renderPickerOption)}
                      </ul>
                    ) : null}
                  </>
                ) : null}
              </>
            )}
          </ResponsivePicker>

          {!showReasoning ? (
            <button
              type="button"
              disabled={!editable || held}
              onClick={() => {
                setShowReasoningRow(true);
                requestAnimationFrame(() => reasoningSelectRef.current?.focus());
              }}
              className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11 max-md:px-2.5 coarse:min-h-11 coarse:px-2.5"
            >
              <Plus aria-hidden className="size-3" />
              <span>
                <Trans>Reasoning</Trans>
              </span>
            </button>
          ) : null}
        </div>

        {modelsUnaddressable ? (
          <UnaddressableRowNotice
            onReveal={() =>
              onRevealKey(reading.frontmatter.some(([k]) => k === "model") ? "model" : "models")
            }
          />
        ) : null}
        <FieldFindings findings={modelsFieldFindings} />
      </DefinitionRow>

      {showReasoning ? (
        <DefinitionRow
          label={<Trans>Reasoning</Trans>}
          fieldId="effort"
          htmlFor={reasoningId}
          flashed={effortFlashed}
        >
          <Select
            value={agentEffortValue || DEFAULT_EFFORT_SENTINEL}
            disabled={!editable || held}
            onValueChange={(nextValue) =>
              handleAgentEffortChange(nextValue === DEFAULT_EFFORT_SENTINEL ? "" : nextValue)
            }
          >
            <SelectTrigger
              ref={reasoningSelectRef}
              id={reasoningId}
              size="sm"
              aria-label={t`Reasoning`}
              className="gap-1.5 border-border-subtle px-2.5 py-0 text-xs text-foreground data-[size=sm]:h-7 max-md:data-[size=sm]:h-11 coarse:data-[size=sm]:h-11 [&_svg:not([class*='size-'])]:size-3.5"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value={DEFAULT_EFFORT_SENTINEL}>{t`The model's own`}</SelectItem>
              {reasoningLevels.map((level) => (
                <SelectItem key={level} value={level}>
                  {reasoningName(level)}
                </SelectItem>
              ))}
              {agentEffortValue && !reasoningLevels.includes(agentEffortValue) ? (
                <SelectItem value={agentEffortValue}>{agentEffortValue}</SelectItem>
              ) : null}
            </SelectContent>
          </Select>
          {effortUnaddressable ? (
            <UnaddressableRowNotice onReveal={() => onRevealKey("effort")} />
          ) : null}
          <FieldFindings findings={findings.get("field:effort")} />
        </DefinitionRow>
      ) : null}
    </>
  );
}

function ModelWhenInput({
  editor,
  model,
  occurrence,
  value,
  editable,
  held,
  autoFocus,
  onAutoFocused,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  model: string;
  occurrence: number;
  value: string;
  editable: boolean;
  held: boolean;
  autoFocus: boolean;
  onAutoFocused: () => void;
  write: WriteField;
  onUnaddressable: (value: boolean) => void;
}) {
  const handlers = useSyncedTextField<
    HTMLInputElement,
    ReadableDefinitionReading,
    readonly PropertyChange[]
  >({
    editor,
    read: (latest) => {
      const entries = readModelEntries(latest);
      const when = entries[findEntryIndex(entries, model, occurrence)]?.when;
      return typeof when === "string" ? when : "";
    },
    changes: (latest, next) => {
      const entries = readModelEntries(latest);
      const index = findEntryIndex(entries, model, occurrence);
      if (index < 0) return [];
      entries[index] = { ...entries[index], when: next };
      return buildModelsWriteChanges(latest, entries);
    },
    value,
    write,
    onUnaddressable,
  });
  const { ref } = handlers;

  useLayoutEffect(() => {
    if (autoFocus && ref.current) {
      ref.current.focus();
      onAutoFocused();
    }
  }, [autoFocus, onAutoFocused, ref]);

  return (
    <div className="mb-1 pl-6">
      <input
        {...handlers}
        type="text"
        defaultValue={value}
        placeholder={t`Use when…`}
        aria-label={t`Use ${model} when`}
        readOnly={held}
        disabled={!editable}
        className="block w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-xs text-muted-foreground placeholder:text-muted-foreground/70 hover:border-border-subtle focus:border-border focus:bg-card focus:text-foreground focus:outline-2 focus:outline-focus focus:-outline-offset-1 read-only:hover:border-transparent disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 coarse:min-h-11"
      />
    </div>
  );
}
