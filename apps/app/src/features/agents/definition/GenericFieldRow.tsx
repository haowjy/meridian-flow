import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { JsonValue } from "@meridian/contracts/threads";
import type { FieldDef, FieldShape } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { PropertyListField } from "@/components/properties/PropertyListField";
import { PROPERTY_FIELD_CLASS } from "@/components/properties/property-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { isPrimitiveList } from "@/core/properties/property-kind";
import { useSyncedTextField } from "@/core/properties/use-synced-text-field";
import type { PropertyChange, PropertyPath } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import { initialValueForShape } from "./field-catalog";
import type { FlowUse } from "./flow-use";
import { isPlainObject, summarizeGenericValue } from "./property-summaries";
import type { WriteField } from "./use-field-write";

export function inferFieldShape(value: JsonValue): FieldShape {
  if (typeof value === "boolean") return { type: "bool" };
  if (value === null || typeof value === "string") {
    return {
      type: "string",
      nonEmpty: false,
      multiline: typeof value === "string" && value.includes("\n"),
    };
  }
  if (Array.isArray(value) && isPrimitiveList(value)) {
    return { type: "list", of: { type: "string", nonEmpty: false, multiline: false } };
  }
  if (isPlainObject(value)) {
    return { type: "map", value: { type: "any" } };
  }
  return { type: "any" };
}

function readValueAtPath(
  reading: ReadableDefinitionReading,
  path: PropertyPath,
): JsonValue | undefined {
  let current: JsonValue | undefined = reading.frontmatter.find(([k]) => k === path[0])?.[1];
  for (let i = 1; i < path.length; i += 1) {
    if (current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(path[i]);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (isPlainObject(current)) {
      current = current[path[i]];
    } else {
      return undefined;
    }
  }
  return current;
}

function applyRelativeObjectChange(
  root: Record<string, JsonValue>,
  rel: readonly string[],
  value: JsonValue | undefined,
) {
  let cursor: Record<string, JsonValue> = root;
  for (let i = 0; i < rel.length - 1; i += 1) {
    const seg = rel[i];
    const next = cursor[seg];
    if (!isPlainObject(next)) {
      if (value === undefined) return;
      const created: Record<string, JsonValue> = {};
      cursor[seg] = created;
      cursor = created;
    } else {
      cursor = next;
    }
  }
  const leaf = rel[rel.length - 1];
  if (value === undefined) delete cursor[leaf];
  else cursor[leaf] = value;
}

const INPUT_CLASS = cn(
  PROPERTY_FIELD_CLASS,
  "min-h-7 w-full border-border-subtle bg-background py-1 leading-4 text-foreground disabled:opacity-60 max-md:min-h-10",
);

/**
 * Generic row for any frontmatter key without a hand-made control.
 * Driven by Mars's `fieldCatalog(kind)` `FieldShape`; falls back to `inferFieldShape`
 * only for keys Mars doesn't read (and `any` values).
 */
export function GenericFieldRow({
  editor,
  path,
  label,
  value,
  shape,
  helpSummary,
  flowUse,
  ignoredTooltip,
  unknownMark,
  open,
  onToggle,
  findings,
  editable,
  held,
  flashed = false,
  indent = false,
  write,
}: {
  editor: Editor;
  path: PropertyPath;
  label?: string;
  value: JsonValue;
  shape?: FieldShape;
  helpSummary?: string;
  flowUse?: FlowUse;
  ignoredTooltip?: string;
  unknownMark?: string;
  open: boolean;
  onToggle: () => void;
  findings?: readonly AgentFinding[];
  editable: boolean;
  held: boolean;
  flashed?: boolean;
  indent?: boolean;
  write: WriteField;
}) {
  const fieldKey = path[path.length - 1];
  const fieldId = path.join(".");
  const [unaddressable, setUnaddressable] = useState(false);
  const resolvedShape = shape ?? inferFieldShape(value);
  const { text, muted } = summarizeGenericValue(value);

  const commitValue = (nextValue: JsonValue): boolean => {
    if (held || !editable) return false;
    const ok = write([{ kind: "set", path, value: nextValue }], { discrete: true });
    setUnaddressable(!ok);
    return ok;
  };

  const removeField = () => {
    if (held || !editable) return;
    const ok = write([{ kind: "remove", path }], { discrete: true });
    setUnaddressable(!ok);
  };

  return (
    <PropertyFieldRow
      label={<span className="font-mono text-[0.75rem]">{label ?? fieldKey}</span>}
      summary={text}
      mutedSummary={muted}
      fieldId={fieldId}
      open={open}
      onToggle={onToggle}
      findings={findings}
      flowUse={flowUse}
      ignoredTooltip={ignoredTooltip}
      unknownMark={unknownMark}
      flashed={flashed}
      indent={indent}
    >
      {helpSummary ? <p className="mb-1.5 text-xs text-muted-foreground">{helpSummary}</p> : null}
      <GenericValueEditor
        editor={editor}
        path={path}
        value={value}
        shape={resolvedShape}
        editable={editable}
        held={held}
        write={write}
        onCommit={commitValue}
        onUnaddressable={setUnaddressable}
      />
      {unaddressable ? <UnaddressableRowNotice /> : null}
      {editable ? (
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            disabled={held}
            onClick={removeField}
            className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-destructive-tint hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40 max-md:min-h-9"
          >
            <Trash2 aria-hidden className="size-3" />
            <span>
              <Trans>Remove</Trans>
            </span>
          </button>
        </div>
      ) : null}
    </PropertyFieldRow>
  );
}

function GenericValueEditor({
  editor,
  path,
  value,
  shape,
  editable,
  held,
  write,
  onCommit,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  value: JsonValue;
  shape: FieldShape;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onCommit: (next: JsonValue) => boolean;
  onUnaddressable: (value: boolean) => void;
}) {
  const fieldKey = path[path.length - 1];

  switch (shape.type) {
    case "bool":
      if (typeof value === "boolean") {
        return (
          <div className="flex items-center gap-2 py-0.5">
            <Switch
              aria-label={t`Value of ${fieldKey}`}
              checked={value}
              disabled={!editable}
              aria-readonly={held || undefined}
              onCheckedChange={(checked) => onCommit(checked)}
            />
            <span className="text-xs text-muted-foreground">{value ? t`Yes` : t`No`}</span>
          </div>
        );
      }
      break;

    case "enum":
      if (typeof value === "string" || value === null) {
        const current = value ?? "";
        const hasCurrent = shape.values.some((item) => item.value === current);
        return (
          <Select
            value={current}
            disabled={!editable || held}
            onValueChange={(nextValue) => onCommit(nextValue)}
          >
            <SelectTrigger
              size="sm"
              aria-label={t`Value of ${fieldKey}`}
              className="gap-1.5 border-border-subtle px-2.5 py-0 text-xs text-foreground data-[size=sm]:h-7 max-md:data-[size=sm]:h-10"
            >
              <SelectValue placeholder={t`Choose…`} />
            </SelectTrigger>
            <SelectContent align="start">
              {shape.values.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  <span>{option.value}</span>
                  {option.summary ? (
                    <span className="ml-2 text-muted-foreground">{option.summary}</span>
                  ) : null}
                </SelectItem>
              ))}
              {current && !hasCurrent ? <SelectItem value={current}>{current}</SelectItem> : null}
            </SelectContent>
          </Select>
        );
      }
      break;

    case "string":
      if (value === null || typeof value === "string") {
        return (
          <GenericTextInput
            editor={editor}
            path={path}
            value={value}
            multiline={shape.multiline || (typeof value === "string" && value.includes("\n"))}
            editable={editable}
            held={held}
            write={write}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      break;

    case "list":
      if (shape.of.type === "enum" && (Array.isArray(value) || typeof value === "string")) {
        const rawItems = Array.isArray(value)
          ? value.filter((item): item is string => typeof item === "string")
          : [value];
        const selected = new Set(rawItems);
        const knownValues = new Set(shape.of.values.map((option) => option.value));
        const extraValues = rawItems.filter((item) => !knownValues.has(item));
        const options = [
          ...shape.of.values,
          ...extraValues.map((item) => ({ value: item, summary: null })),
        ];
        return (
          <div className="flex flex-wrap gap-1">
            {options.map((option) => {
              const active = selected.has(option.value);
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  disabled={!editable || held}
                  title={option.summary ?? undefined}
                  onClick={() => {
                    const next = active
                      ? [...selected].filter((v) => v !== option.value)
                      : [...selected, option.value];
                    onCommit(next);
                  }}
                  className={cn(
                    "focus-ring inline-flex h-6 items-center rounded-md border px-2 text-xs transition-colors disabled:opacity-50 max-md:min-h-9",
                    active
                      ? "border-primary bg-primary-tint text-jade-text"
                      : "border-border-subtle bg-ink-fill text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.value}
                </button>
              );
            })}
          </div>
        );
      }
      if (
        shape.of.type === "object" &&
        Array.isArray(value) &&
        value.every((item) => isPlainObject(item))
      ) {
        return (
          <NestedObjectListEditor
            editor={editor}
            path={path}
            items={value}
            fields={shape.of.fields}
            editable={editable}
            held={held}
            write={write}
            onCommit={onCommit}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      if (Array.isArray(value) && isPrimitiveList(value)) {
        return (
          <PropertyListField
            editor={editor}
            fieldKey={fieldKey}
            values={value}
            editable={editable}
            held={held}
            onCommit={onCommit}
          />
        );
      }
      if (isPlainObject(value)) {
        return (
          <NestedMapEditor
            editor={editor}
            path={path}
            objectValue={value}
            valueShape={{ type: "any" }}
            editable={editable}
            held={held}
            write={write}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      break;

    case "map":
      if (isPlainObject(value)) {
        return (
          <NestedMapEditor
            editor={editor}
            path={path}
            objectValue={value}
            valueShape={shape.value}
            editable={editable}
            held={held}
            write={write}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      break;

    case "object":
      if (isPlainObject(value)) {
        return (
          <NestedObjectFieldsEditor
            editor={editor}
            path={path}
            objectValue={value}
            fields={shape.fields}
            editable={editable}
            held={held}
            write={write}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      break;

    case "any":
      if (typeof value === "number") {
        return (
          <GenericNumberInput
            fieldKey={fieldKey}
            value={value}
            editable={editable}
            held={held}
            onCommit={onCommit}
          />
        );
      }
      if (isPlainObject(value)) {
        return (
          <NestedMapEditor
            editor={editor}
            path={path}
            objectValue={value}
            valueShape={{ type: "any" }}
            editable={editable}
            held={held}
            write={write}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      if (typeof value === "boolean" || typeof value === "string" || value === null) {
        return (
          <GenericValueEditor
            editor={editor}
            path={path}
            value={value}
            shape={inferFieldShape(value)}
            editable={editable}
            held={held}
            write={write}
            onCommit={onCommit}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      if (Array.isArray(value) && isPrimitiveList(value)) {
        return (
          <PropertyListField
            editor={editor}
            fieldKey={fieldKey}
            values={value}
            editable={editable}
            held={held}
            onCommit={onCommit}
          />
        );
      }
      break;
  }

  return (
    <div className="space-y-1">
      <pre className="overflow-x-auto rounded-sm bg-ink-fill/70 px-2 py-1.5 font-mono text-xs text-muted-foreground">
        {JSON.stringify(value, null, 2)}
      </pre>
      <UnaddressableRowNotice />
    </div>
  );
}

function NestedObjectListEditor({
  editor,
  path,
  items,
  fields,
  editable,
  held,
  write,
  onCommit,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  items: readonly Record<string, JsonValue>[];
  fields: readonly FieldDef[];
  editable: boolean;
  held: boolean;
  write: WriteField;
  onCommit: (next: JsonValue) => boolean;
  onUnaddressable: (value: boolean) => void;
}) {
  const makeEntryWrite =
    (index: number): WriteField =>
    (changesOrFn, options) =>
      write((latest) => {
        const resolved = typeof changesOrFn === "function" ? changesOrFn(latest) : changesOrFn;
        const currentList = readValueAtPath(latest, path);
        if (!Array.isArray(currentList)) return [];
        const nextList = currentList.map((item) =>
          isPlainObject(item) ? structuredClone(item) : item,
        );
        const target = nextList[index];
        if (!isPlainObject(target)) return [];
        for (const change of resolved) {
          if (change.kind === "rename") continue;
          const rel = change.path.slice(path.length + 1);
          if (rel.length === 0) continue;
          applyRelativeObjectChange(target, rel, change.kind === "set" ? change.value : undefined);
        }
        return [{ kind: "set", path, value: nextList }];
      }, options);

  return (
    <div className="flex flex-col gap-2">
      {items.length === 0 ? (
        <p className="px-1 py-0.5 text-xs text-muted-foreground">
          <Trans>No entries yet</Trans>
        </p>
      ) : null}

      {items.map((item, index) => (
        <div
          key={`${path.join(".")}:${index}`}
          className="rounded-md border border-border-subtle bg-ink-fill/30 p-1.5"
        >
          <NestedObjectFieldsEditor
            editor={editor}
            path={[...path, String(index)]}
            objectValue={item}
            fields={fields}
            editable={editable}
            held={held}
            write={makeEntryWrite(index)}
            onUnaddressable={onUnaddressable}
          />
          {editable ? (
            <div className="mt-1 flex justify-end">
              <button
                type="button"
                disabled={held}
                onClick={() => onCommit(items.filter((_, i) => i !== index))}
                className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-destructive-tint hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40 max-md:min-h-9"
              >
                <Trash2 aria-hidden className="size-3" />
                <span>
                  <Trans>Remove entry</Trans>
                </span>
              </button>
            </div>
          ) : null}
        </div>
      ))}

      {editable ? (
        <div className="flex items-center">
          <button
            type="button"
            disabled={held}
            onClick={() => onCommit([...items, {}])}
            className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-9"
          >
            <Plus aria-hidden className="size-3" />
            <span>
              <Trans>Add entry</Trans>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

function NestedObjectFieldsEditor({
  editor,
  path,
  objectValue,
  fields,
  editable,
  held,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  objectValue: Record<string, JsonValue>;
  fields: readonly FieldDef[];
  editable: boolean;
  held: boolean;
  write: WriteField;
  onUnaddressable: (value: boolean) => void;
}) {
  const [openChild, setOpenChild] = useState<string | null>(null);
  const fieldByKey = new Map(fields.map((def) => [def.key, def]));
  const presentKeys = Object.keys(objectValue);
  const unsetFields = fields.filter((def) => def.status === "current" && !(def.key in objectValue));

  const addSubField = (def: FieldDef) => {
    if (held || !editable) return;
    const childPath: PropertyPath = [...path, def.key];
    const ok = write(
      [{ kind: "set", path: childPath, value: initialValueForShape(def.shape, def.default) }],
      {
        discrete: true,
      },
    );
    onUnaddressable(!ok);
    if (ok) setOpenChild(def.key);
  };

  return (
    <div className="flex flex-col gap-0.5">
      {presentKeys.map((childKey) => {
        const def = fieldByKey.get(childKey);
        return (
          <GenericFieldRow
            key={childKey}
            editor={editor}
            path={[...path, childKey]}
            value={objectValue[childKey]}
            shape={def?.shape}
            helpSummary={def?.summary}
            open={openChild === childKey}
            onToggle={() => setOpenChild((prev) => (prev === childKey ? null : childKey))}
            editable={editable}
            held={held}
            write={write}
          />
        );
      })}
      {editable && unsetFields.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-center gap-1 px-1">
          {unsetFields.map((def) => (
            <button
              key={def.key}
              type="button"
              disabled={held}
              title={def.summary}
              onClick={() => addSubField(def)}
              className="focus-ring inline-flex h-6 items-center gap-1 rounded-md border border-border-subtle bg-ink-fill/50 px-1.5 font-mono text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-9"
            >
              <Plus aria-hidden className="size-3" />
              <span>{def.key}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function NestedMapEditor({
  editor,
  path,
  objectValue,
  valueShape,
  editable,
  held,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  objectValue: Record<string, JsonValue>;
  valueShape: FieldShape;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onUnaddressable: (value: boolean) => void;
}) {
  const entries = Object.entries(objectValue);
  const [openChild, setOpenChild] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const commitNewChild = () => {
    const trimmed = newKey.trim();
    if (!trimmed || trimmed in objectValue) return;
    const childPath: PropertyPath = [...path, trimmed];
    const ok = write([{ kind: "set", path: childPath, value: initialValueForShape(valueShape) }], {
      discrete: true,
    });
    onUnaddressable(!ok);
    if (ok) {
      setAdding(false);
      setNewKey("");
      setOpenChild(trimmed);
    }
  };

  return (
    <div className="flex flex-col gap-0.5">
      {entries.length === 0 && !adding ? (
        <p className="px-1 py-0.5 text-xs text-muted-foreground">
          <Trans>No fields yet</Trans>
        </p>
      ) : null}

      {entries.map(([childKey, childValue]) => (
        <GenericFieldRow
          key={childKey}
          editor={editor}
          path={[...path, childKey]}
          value={childValue}
          shape={valueShape.type === "any" ? undefined : valueShape}
          open={openChild === childKey}
          onToggle={() => setOpenChild((prev) => (prev === childKey ? null : childKey))}
          editable={editable}
          held={held}
          write={write}
        />
      ))}

      {editable && adding ? (
        <div className="mt-1 flex items-center gap-1.5 px-1">
          <input
            ref={inputRef}
            type="text"
            value={newKey}
            onChange={(event) => setNewKey(event.target.value)}
            placeholder={t`Field name`}
            aria-label={t`New field name`}
            readOnly={held}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitNewChild();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setAdding(false);
                setNewKey("");
              }
            }}
            onBlur={() => {
              if (!newKey.trim()) setAdding(false);
              else commitNewChild();
            }}
            className={cn(INPUT_CLASS, "max-w-48 font-mono text-xs")}
          />
        </div>
      ) : editable ? (
        <div className="mt-1 flex items-center">
          <button
            type="button"
            disabled={held}
            onClick={() => {
              setAdding(true);
              requestAnimationFrame(() => inputRef.current?.focus());
            }}
            className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-9"
          >
            <Plus aria-hidden className="size-3" />
            <span>
              <Trans>Add field</Trans>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

function GenericTextInput({
  editor,
  path,
  value,
  multiline,
  editable,
  held,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  value: string | null;
  multiline: boolean;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onUnaddressable: (unaddressable: boolean) => void;
}) {
  const stringValue = value ?? "";
  const fieldKey = path[path.length - 1];
  const handlers = useSyncedTextField<
    HTMLTextAreaElement,
    ReadableDefinitionReading,
    readonly PropertyChange[]
  >({
    editor,
    read: (latest) => {
      const current = readValueAtPath(latest, path);
      return typeof current === "string" ? current : "";
    },
    changes: (latest, next) => {
      const current = readValueAtPath(latest, path);
      return [
        {
          kind: "set",
          path,
          value: current === null && next === "" ? null : next,
        },
      ];
    },
    value: stringValue,
    write,
    onUnaddressable,
  });

  return (
    <textarea
      {...handlers}
      rows={multiline ? 2 : 1}
      defaultValue={stringValue}
      placeholder={t`Empty`}
      aria-label={t`Value of ${fieldKey}`}
      readOnly={held}
      disabled={!editable}
      className={cn(INPUT_CLASS, "resize-none overflow-hidden")}
    />
  );
}

function GenericNumberInput({
  fieldKey,
  value,
  editable,
  held,
  onCommit,
}: {
  fieldKey: string;
  value: number;
  editable: boolean;
  held: boolean;
  onCommit: (next: JsonValue) => boolean;
}) {
  const [draft, setDraft] = useState(String(value));

  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed === "") {
      setDraft(String(value));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    if (parsed !== value) onCommit(parsed);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft}
      aria-label={t`Value of ${fieldKey}`}
      readOnly={held}
      disabled={!editable}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
          event.currentTarget.blur();
        }
      }}
      className={cn(INPUT_CLASS, "max-w-44 tabular-nums")}
    />
  );
}
