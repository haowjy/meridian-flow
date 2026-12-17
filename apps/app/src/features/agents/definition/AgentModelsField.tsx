import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { ModelList, ModelOption } from "@meridian/contracts/protocol";
import type {
  JsonValue,
  AgentFields as MarsAgentFields,
  ModelEntry,
} from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { AlertTriangle, ChevronDown, CircleChevronDown, Cpu, Plus } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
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
import {
  DefinitionPropertyRow,
  FieldFindings,
  PROPERTY_ICON_CLASS,
  UnaddressableRowNotice,
} from "./DefinitionRow";
import { DEFINITION_INPUT_BASE } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
import { definitionFieldCatalog, flowEffortOptions, initialValueForShape } from "./field-catalog";
import { modelEntryFlowUseOf } from "./flow-use";
import { NestedObjectFieldsEditor } from "./GenericFieldRow";
import { isPlainObject, summarizeModels } from "./property-summaries";
import type { WriteField } from "./use-field-write";

const DEFAULT_EFFORT_SENTINEL = "__default__";
const OWNED_MODEL_ENTRY_KEYS: ReadonlySet<string> = new Set([
  "model",
  "when",
  "no-fallback",
  "effort",
]);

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

function rawModelsArray(reading: ReadableDefinitionReading): readonly JsonValue[] | null {
  if (reading.frontmatter.some(([key]) => key === "model")) return null;
  const entry = reading.frontmatter.find(([key]) => key === "models")?.[1];
  return Array.isArray(entry) ? entry : null;
}

function buildModelFieldWriteChanges(
  reading: ReadableDefinitionReading,
  index: number,
  key: string,
  value: JsonValue | undefined,
): PropertyChange[] {
  const raw = rawModelsArray(reading);
  if (raw && index >= 0 && index < raw.length) {
    const item = raw[index];
    if (isPlainObject(item)) {
      if (value === undefined) {
        if (!(key in item)) return [];
        const remainingKeys = Object.keys(item).filter((k) => k !== key);
        if (
          remainingKeys.length === 1 &&
          remainingKeys[0] === "model" &&
          typeof item.model === "string"
        ) {
          return [{ kind: "set", path: ["models", index], value: item.model }];
        }
        return [{ kind: "remove", path: ["models", index, key] }];
      }
      return [{ kind: "set", path: ["models", index, key], value }];
    }
    if (typeof item === "string") {
      if (value === undefined) return [];
      return [{ kind: "set", path: ["models", index], value: { model: item, [key]: value } }];
    }
  }
  const current = readModelEntries(reading);
  if (index < 0 || index >= current.length) return [];
  const next = [...current];
  const copy = { ...next[index] };
  if (value === undefined) delete copy[key];
  else copy[key] = value;
  next[index] = copy;
  return buildModelsWriteChanges(reading, next);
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
  modelsOpen,
  onToggleModels,
  modelsDescription,
  effortVisible,
  effortAutoFocus,
  effortDescription,
  onRemoveEffort,
  modelsFlashed,
  effortFlashed,
  write,
}: {
  editor: Editor;
  reading: ReadableDefinitionReading;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  modelsOpen: boolean;
  onToggleModels: () => void;
  modelsDescription?: string;
  effortVisible: boolean;
  effortAutoFocus: boolean;
  effortDescription?: string;
  onRemoveEffort?: () => void;
  modelsFlashed: boolean;
  effortFlashed: boolean;
  write: WriteField;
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
  const [pendingFocusWhenKey, setPendingFocusWhenKey] = useState<string | null>(null);
  const [openExtra, setOpenExtra] = useState<{ rowKey: string; key: string } | null>(null);
  const reasoningId = useId();
  const experimentalNoteId = useId();

  const modelsDef = definitionFieldCatalog("agent").find((def) => def.key === "models");
  const extraModelFields =
    modelsDef?.shape.type === "list" && modelsDef.shape.of.type === "object"
      ? modelsDef.shape.of.fields.filter(
          (def) =>
            !OWNED_MODEL_ENTRY_KEYS.has(def.key) && modelEntryFlowUseOf(def.key) !== "ignores",
        )
      : [];

  const agentEffort = fields.effort;
  const hasAgentEffort = agentEffort !== null && agentEffort !== "auto";
  const modelsSummary = summarizeModels(
    entries.map((entry) => entry.model),
    modelList,
  );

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

  const mutateModelField = useCallback(
    (
      model: string,
      occurrence: number,
      key: string,
      value: JsonValue | undefined,
      discrete = true,
    ): boolean => {
      if (held || !editable) return false;
      const ok = write(
        (latest) => {
          const current = readModelEntries(latest);
          const idx = findEntryIndex(current, model, occurrence);
          if (idx < 0) return [];
          return buildModelFieldWriteChanges(latest, idx, key, value);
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
  const allModelsFindings: AgentFinding[] = [
    ...modelsFieldFindings,
    ...entries.flatMap((entry) => findings.get(`model:${entry.model}`) ?? []),
  ];

  const handleAgentEffortChange = (nextValue: string) => {
    if (held || !editable) return;
    if (!nextValue) {
      const ok = write([{ kind: "remove", path: ["effort"] }]);
      setEffortUnaddressable(!ok);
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
          if (held || !editable) return;
          const ok = write((latest) => {
            const raw = rawModelsArray(latest);
            if (raw) return [{ kind: "set", path: ["models", raw.length], value: name }];
            return buildModelsWriteChanges(latest, [...readModelEntries(latest), { model: name }]);
          });
          setModelsUnaddressable(!ok);
        }}
      />
    </li>
  );

  const effortChoices = flowEffortOptions();
  const effortSummaryByValue = new Map<string, string>(
    effortChoices.map((option) => [option.value, option.summary]),
  );
  const autoEffortSummary = effortSummaryByValue.get("auto");
  const selectableEffortOptions = effortChoices.filter((option) => option.value !== "auto");
  const agentEffortValue = !agentEffort || agentEffort === "auto" ? "" : agentEffort;

  return (
    <>
      <DefinitionPropertyRow
        icon={<Cpu aria-hidden className={PROPERTY_ICON_CLASS} />}
        label={<Trans>Models</Trans>}
        labelDescription={modelsDescription}
        summary={modelsSummary.text}
        mutedSummary={modelsSummary.muted}
        fieldId="models"
        open={modelsOpen}
        interactive={editable}
        onToggle={onToggleModels}
        findings={modelsFieldFindings}
        badgeFindings={allModelsFindings}
        flashed={modelsFlashed}
        reserveRemoveSlot={editable}
      >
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
                  mutateModelField(
                    entry.model,
                    occurrence,
                    "no-fallback",
                    entry["no-fallback"] ? undefined : true,
                  ),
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
                  const ok = mutateModelField(
                    entry.model,
                    occurrence,
                    "when",
                    adding ? "" : undefined,
                  );
                  if (ok && adding) setPendingFocusWhenKey(rowKey);
                },
              },
              ...extraModelFields
                .filter((def) => def.status === "current" && !(def.key in entry))
                .map((def, extraIdx) => ({
                  id: `extra:${def.key}`,
                  label: def.key,
                  detail: def.summary,
                  separatorBefore: extraIdx === 0,
                  onSelect: () => {
                    const ok = mutateModelField(
                      entry.model,
                      occurrence,
                      def.key,
                      initialValueForShape(def.shape, def.default),
                    );
                    if (ok) setOpenExtra({ rowKey, key: def.key });
                  },
                })),
              {
                id: "remove",
                label: t`Remove`,
                tone: "destructive",
                separatorBefore: true,
                onSelect: () => {
                  if (held || !editable) return;
                  const ok = write((latest) => {
                    const current = readModelEntries(latest);
                    const idx = findEntryIndex(current, entry.model, occurrence);
                    if (idx < 0) return [];
                    const raw = rawModelsArray(latest);
                    if (raw && raw.length > 1) {
                      return [{ kind: "remove", path: ["models", idx] }];
                    }
                    const next = [...current];
                    next.splice(idx, 1);
                    return buildModelsWriteChanges(latest, next);
                  });
                  setModelsUnaddressable(!ok);
                },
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
                      const nextEffort =
                        nextValue === DEFAULT_EFFORT_SENTINEL ? undefined : nextValue;
                      mutateModelField(entry.model, occurrence, "effort", nextEffort);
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
                      <SelectItem
                        value={DEFAULT_EFFORT_SENTINEL}
                        note={hasAgentEffort ? undefined : autoEffortSummary}
                      >
                        {hasAgentEffort ? t`Same as the Agent` : t`Model default`}
                      </SelectItem>
                      {hasAgentEffort || currentEffort === "auto" ? (
                        <SelectItem value="auto" note={autoEffortSummary}>
                          {t`Model default`}
                        </SelectItem>
                      ) : null}
                      {efforts.map((level) => (
                        <SelectItem
                          key={level}
                          value={level}
                          note={effortSummaryByValue.get(level)}
                        >
                          {reasoningName(level)}
                        </SelectItem>
                      ))}
                      {hasUnknownEffort ? (
                        <SelectItem value={currentEffort}>{currentEffort}</SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>

                  {editable ? (
                    <ResponsiveActionMenu
                      title={entry.model}
                      disabled={held}
                      items={menuItems}
                      trigger={
                        <button
                          type="button"
                          aria-label={t`${entry.model}: more`}
                          className="focus-ring grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 max-md:size-11 coarse:size-11"
                        >
                          <ChevronDown aria-hidden className="size-3.5" />
                        </button>
                      }
                    />
                  ) : null}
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

                {Object.keys(entry).some(
                  (key) =>
                    !OWNED_MODEL_ENTRY_KEYS.has(key) && modelEntryFlowUseOf(key) !== "ignores",
                ) ? (
                  <div className="mb-1 pl-6">
                    <NestedObjectFieldsEditor
                      editor={editor}
                      path={["models", index]}
                      objectValue={Object.fromEntries(
                        Object.entries(entry).filter(
                          (pair): pair is [string, JsonValue] => pair[1] !== undefined,
                        ),
                      )}
                      fields={extraModelFields}
                      ownedKeys={OWNED_MODEL_ENTRY_KEYS}
                      hideKey={(key) => modelEntryFlowUseOf(key) === "ignores"}
                      showUnsetButtons={false}
                      openChild={openExtra?.rowKey === rowKey ? openExtra.key : null}
                      onOpenChildChange={(key) => setOpenExtra(key ? { rowKey, key } : null)}
                      editable={editable}
                      held={held}
                      write={write}
                      onUnaddressable={setModelsUnaddressable}
                    />
                  </div>
                ) : null}

                <FieldFindings findings={rowFindings} className="mb-1 pl-6" />
              </div>
            );
          })}
        </div>

        {editable ? (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <ResponsivePicker
              title={t`Add model`}
              open={pickerOpen}
              onOpenChange={setPickerOpen}
              trigger={
                <button
                  type="button"
                  disabled={held}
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
          </div>
        ) : null}

        {modelsUnaddressable ? <UnaddressableRowNotice /> : null}
      </DefinitionPropertyRow>

      {effortVisible ? (
        <DefinitionPropertyRow
          icon={<CircleChevronDown aria-hidden className={PROPERTY_ICON_CLASS} />}
          label={<Trans>Reasoning</Trans>}
          labelDescription={effortDescription}
          fieldId="effort"
          interactive={editable}
          findings={findings.get("field:effort")}
          flashed={effortFlashed}
          onRemove={onRemoveEffort}
          removeLabel={t`Remove reasoning`}
          removeDisabled={held}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <InlineEffortSelect
              id={reasoningId}
              value={agentEffortValue}
              autoFocus={effortAutoFocus}
              autoEffortSummary={autoEffortSummary}
              selectableEffortOptions={selectableEffortOptions}
              editable={editable}
              held={held}
              onChange={handleAgentEffortChange}
            />
            {effortUnaddressable ? <UnaddressableRowNotice /> : null}
          </div>
        </DefinitionPropertyRow>
      ) : null}
    </>
  );
}

function InlineEffortSelect({
  id,
  value,
  autoFocus = false,
  autoEffortSummary,
  selectableEffortOptions,
  editable,
  held,
  onChange,
}: {
  id: string;
  value: string;
  autoFocus?: boolean;
  autoEffortSummary: string | undefined;
  selectableEffortOptions: readonly { value: string; summary?: string }[];
  editable: boolean;
  held: boolean;
  onChange: (next: string) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!autoFocus) return;
    triggerRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  return (
    <Select
      value={value || DEFAULT_EFFORT_SENTINEL}
      disabled={!editable || held}
      onValueChange={(nextValue) =>
        onChange(nextValue === DEFAULT_EFFORT_SENTINEL ? "" : nextValue)
      }
    >
      <SelectTrigger
        ref={triggerRef}
        id={id}
        size="sm"
        aria-label={t`Reasoning`}
        className="max-w-full min-w-0 gap-1.5 border-border-subtle px-2 py-0 text-xs text-foreground data-[size=sm]:h-6 max-md:data-[size=sm]:h-9 [&_svg:not([class*='size-'])]:size-3.5"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start">
        <SelectItem value={DEFAULT_EFFORT_SENTINEL} note={autoEffortSummary}>
          {t`Model default`}
        </SelectItem>
        {selectableEffortOptions.map((option) => (
          <SelectItem key={option.value} value={option.value} note={option.summary}>
            {reasoningName(option.value)}
          </SelectItem>
        ))}
        {value && !selectableEffortOptions.some((option) => option.value === value) ? (
          <SelectItem value={value}>{value}</SelectItem>
        ) : null}
      </SelectContent>
    </Select>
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
      return buildModelFieldWriteChanges(latest, index, "when", next);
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
        className={cn(
          DEFINITION_INPUT_BASE,
          "w-full text-xs text-muted-foreground focus:text-foreground max-md:min-h-11 coarse:min-h-11",
        )}
      />
    </div>
  );
}
