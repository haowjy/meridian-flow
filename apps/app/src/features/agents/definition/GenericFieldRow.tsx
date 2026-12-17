import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { JsonValue } from "@meridian/contracts/threads";
import type { FieldDef, FieldShape } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { Plus, Trash2 } from "lucide-react";
import { type FocusEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { PropertyListField } from "@/components/properties/PropertyListField";
import { PROPERTY_FIELD_CLASS } from "@/components/properties/property-field";
import { Chip } from "@/components/ui/chip";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isPrimitiveList } from "@/core/properties/property-kind";
import type { PropertyPath } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import {
  DefinitionPropertyRow,
  fieldIconForValue,
  PropertyCheckbox,
  UnaddressableRowNotice,
} from "./DefinitionRow";
import {
  type CloseField,
  InlineNumberField,
  InlineTextField,
  isStayingInFieldRow,
} from "./DefinitionTextField";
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
    const seg = path[i];
    if (Array.isArray(current)) {
      if (typeof seg !== "number" || !Number.isInteger(seg) || seg < 0 || seg >= current.length) {
        return undefined;
      }
      current = current[seg];
    } else if (isPlainObject(current) && typeof seg === "string") {
      current = current[seg];
    } else {
      return undefined;
    }
  }
  return current;
}

const INPUT_CLASS = cn(
  PROPERTY_FIELD_CLASS,
  "min-h-7 w-full border-border-subtle bg-ink-fill py-1 leading-4 text-foreground disabled:opacity-60 max-md:min-h-10",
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
  unknownMark,
  open,
  onToggle,
  onClose,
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
  unknownMark?: string;
  open: boolean;
  onToggle: () => void;
  onClose?: CloseField;
  findings?: readonly AgentFinding[];
  editable: boolean;
  held: boolean;
  flashed?: boolean;
  indent?: boolean;
  write: WriteField;
}) {
  const fieldKey = String(path[path.length - 1]);
  const fieldId = path.join(".");
  const switchId = useId();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [unaddressable, setUnaddressable] = useState(false);
  const resolvedShape = shape ?? inferFieldShape(value);
  const { text, muted } = summarizeGenericValue(value);

  const handleClose: CloseField = (options) => {
    if (onClose) {
      onClose(options);
      return;
    }
    onToggle();
    if (options?.restoreFocus) {
      requestAnimationFrame(() => {
        rowRef.current?.querySelector<HTMLButtonElement>("[data-property-trigger]")?.focus();
      });
    }
  };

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

  const rowIcon = fieldIconForValue(value, resolvedShape);
  const displayLabel = label ?? fieldKey;
  const removeProps = editable
    ? {
        onRemove: removeField,
        removeLabel: t`Remove ${displayLabel}`,
        removeDisabled: held,
      }
    : {};

  if (
    (resolvedShape.type === "bool" || resolvedShape.type === "any") &&
    typeof value === "boolean"
  ) {
    return (
      <DefinitionPropertyRow
        rowRef={rowRef}
        icon={rowIcon}
        label={displayLabel}
        labelHtmlFor={switchId}
        labelDescription={helpSummary}
        fieldId={fieldId}
        interactive={editable}
        findings={findings}
        flowUse={flowUse}
        unknownMark={unknownMark}
        flashed={flashed}
        indent={indent}
        {...removeProps}
      >
        <div className="flex items-center gap-2 px-2">
          <PropertyCheckbox
            id={switchId}
            ariaLabel={t`Value of ${fieldKey}`}
            checked={value}
            disabled={!editable}
            readOnly={held}
            onCheckedChange={(checked) => commitValue(checked)}
          />
          {unaddressable ? <UnaddressableRowNotice /> : null}
        </div>
      </DefinitionPropertyRow>
    );
  }

  if (resolvedShape.type === "enum" && (typeof value === "string" || value === null)) {
    return (
      <DefinitionPropertyRow
        rowRef={rowRef}
        icon={rowIcon}
        label={displayLabel}
        labelDescription={helpSummary}
        fieldId={fieldId}
        interactive={editable}
        findings={findings}
        flowUse={flowUse}
        unknownMark={unknownMark}
        flashed={flashed}
        indent={indent}
        {...removeProps}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <InlineEnumSelect
            fieldKey={fieldKey}
            value={value}
            options={resolvedShape.values}
            autoFocus={open}
            editable={editable}
            held={held}
            onCommit={commitValue}
          />
          {unaddressable ? <UnaddressableRowNotice /> : null}
        </div>
      </DefinitionPropertyRow>
    );
  }

  if (resolvedShape.type === "any" && typeof value === "number") {
    return (
      <DefinitionPropertyRow
        rowRef={rowRef}
        icon={rowIcon}
        label={displayLabel}
        labelDescription={helpSummary}
        fieldId={fieldId}
        interactive={editable}
        findings={findings}
        flowUse={flowUse}
        unknownMark={unknownMark}
        flashed={flashed}
        indent={indent}
        {...removeProps}
      >
        <div className="min-w-0 flex-1">
          <InlineNumberField
            value={value}
            autoFocus={open}
            variant="inline"
            ariaLabel={t`Value of ${fieldKey}`}
            editable={editable}
            held={held}
            onCommit={(next) => commitValue(next)}
          />
          {unaddressable ? <UnaddressableRowNotice /> : null}
        </div>
      </DefinitionPropertyRow>
    );
  }

  const isDirectString =
    (resolvedShape.type === "string" || resolvedShape.type === "any") &&
    (value === null || typeof value === "string") &&
    !(resolvedShape.type === "string" && resolvedShape.multiline) &&
    !(typeof value === "string" && (value.includes("\n") || value.length > 80));

  if (isDirectString) {
    return (
      <DefinitionPropertyRow
        rowRef={rowRef}
        icon={rowIcon}
        label={displayLabel}
        labelDescription={helpSummary}
        fieldId={fieldId}
        interactive={editable}
        findings={findings}
        flowUse={flowUse}
        unknownMark={unknownMark}
        flashed={flashed}
        indent={indent}
        {...removeProps}
      >
        <div className="min-w-0 flex-1">
          <InlineTextField
            value={value ?? ""}
            autoFocus={open}
            variant="inline"
            placeholder={t`Empty`}
            ariaLabel={t`Value of ${fieldKey}`}
            editable={editable}
            held={held}
            onCommit={(next) => commitValue(value === null && next === "" ? null : next)}
            onUnaddressable={setUnaddressable}
          />
          {unaddressable ? <UnaddressableRowNotice /> : null}
        </div>
      </DefinitionPropertyRow>
    );
  }

  const chipItems =
    Array.isArray(value) && value.length > 0 && isPrimitiveList(value)
      ? value.map((item) => String(item))
      : null;

  const summaryNode = chipItems ? (
    <span className="flex flex-wrap items-center gap-1">
      {chipItems.map((item, idx) => (
        <Chip
          key={`${item}#${idx}`}
          kind="label"
          tone="neutral"
          className="max-w-full py-0 font-normal"
        >
          <span className="truncate">{item}</span>
        </Chip>
      ))}
    </span>
  ) : (
    text
  );

  return (
    <DefinitionPropertyRow
      rowRef={rowRef}
      icon={rowIcon}
      label={displayLabel}
      labelDescription={helpSummary}
      summary={summaryNode}
      mutedSummary={muted}
      fieldId={fieldId}
      open={open}
      interactive={editable}
      onToggle={onToggle}
      findings={findings}
      flowUse={flowUse}
      unknownMark={unknownMark}
      flashed={flashed}
      indent={indent}
      {...removeProps}
    >
      <GenericValueEditor
        editor={editor}
        path={path}
        value={value}
        shape={resolvedShape}
        editable={editable}
        held={held}
        write={write}
        onCommit={commitValue}
        onClose={handleClose}
        onUnaddressable={setUnaddressable}
      />
      {unaddressable ? <UnaddressableRowNotice /> : null}
    </DefinitionPropertyRow>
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
  onClose,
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
  onClose: CloseField;
  onUnaddressable: (value: boolean) => void;
}) {
  const fieldKey = String(path[path.length - 1]);

  switch (shape.type) {
    case "enum":
      if (typeof value === "string" || value === null) {
        return (
          <InlineEnumSelect
            fieldKey={fieldKey}
            value={value}
            options={shape.values}
            editable={editable}
            held={held}
            onCommit={onCommit}
            onClose={onClose}
          />
        );
      }
      break;

    case "string":
      if (value === null || typeof value === "string") {
        return (
          <InlineTextField
            value={value ?? ""}
            multiline={shape.multiline || (typeof value === "string" && value.includes("\n"))}
            placeholder={t`Empty`}
            ariaLabel={t`Value of ${fieldKey}`}
            editable={editable}
            held={held}
            onCommit={(next) => onCommit(value === null && next === "" ? null : next)}
            onClose={onClose}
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
        return (
          <InlineEnumListField
            items={rawItems}
            options={shape.of.values}
            editable={editable}
            held={held}
            onCommit={onCommit}
            onClose={onClose}
          />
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
          <InlineListField
            editor={editor}
            fieldKey={fieldKey}
            values={value}
            editable={editable}
            held={held}
            onCommit={onCommit}
            onClose={onClose}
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
          <InlineNumberField
            value={value}
            ariaLabel={t`Value of ${fieldKey}`}
            editable={editable}
            held={held}
            onCommit={(next) => onCommit(next)}
            onClose={onClose}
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
            onClose={onClose}
            onUnaddressable={onUnaddressable}
          />
        );
      }
      if (Array.isArray(value) && isPrimitiveList(value)) {
        return (
          <InlineListField
            editor={editor}
            fieldKey={fieldKey}
            values={value}
            editable={editable}
            held={held}
            onCommit={onCommit}
            onClose={onClose}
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
  const removeEntry = (index: number) => {
    if (held || !editable) return;
    if (items.length <= 1) {
      onCommit([]);
      return;
    }
    const ok = write([{ kind: "remove", path: [...path, index] }], { discrete: true });
    onUnaddressable(!ok);
  };

  const addEntry = () => {
    if (held || !editable) return;
    const ok = write(
      (latest) => {
        const currentList = readValueAtPath(latest, path);
        if (!Array.isArray(currentList)) return [{ kind: "set", path, value: [{}] }];
        return [{ kind: "set", path: [...path, currentList.length], value: {} }];
      },
      { discrete: true },
    );
    onUnaddressable(!ok);
  };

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
            path={[...path, index]}
            objectValue={item}
            fields={fields}
            editable={editable}
            held={held}
            write={write}
            onUnaddressable={onUnaddressable}
          />
          {editable ? (
            <div className="mt-1 flex justify-end">
              <button
                type="button"
                disabled={held}
                onClick={() => removeEntry(index)}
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
            onClick={addEntry}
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

export function NestedObjectFieldsEditor({
  editor,
  path,
  objectValue,
  fields,
  ownedKeys,
  flowUseForKey,
  showUnsetButtons = true,
  openChild: controlledOpenChild,
  onOpenChildChange,
  editable,
  held,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  objectValue: Record<string, JsonValue>;
  fields: readonly FieldDef[];
  ownedKeys?: ReadonlySet<string>;
  flowUseForKey?: (key: string) => FlowUse | undefined;
  showUnsetButtons?: boolean;
  openChild?: string | null;
  onOpenChildChange?: (key: string | null) => void;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onUnaddressable: (value: boolean) => void;
}) {
  const [internalOpenChild, setInternalOpenChild] = useState<string | null>(null);
  const openChild = controlledOpenChild !== undefined ? controlledOpenChild : internalOpenChild;
  const setOpenChild = onOpenChildChange ?? setInternalOpenChild;

  const fieldByKey = new Map(fields.map((def) => [def.key, def]));
  const presentKeys = Object.keys(objectValue).filter((key) => !ownedKeys?.has(key));
  const unsetFields = showUnsetButtons
    ? fields.filter(
        (def) => def.status === "current" && !ownedKeys?.has(def.key) && !(def.key in objectValue),
      )
    : [];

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
            flowUse={flowUseForKey?.(childKey)}
            open={openChild === childKey}
            onToggle={() => setOpenChild(openChild === childKey ? null : childKey)}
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

function InlineEnumSelect({
  fieldKey,
  value,
  options,
  autoFocus = false,
  editable,
  held,
  onCommit,
  onClose,
}: {
  fieldKey: string;
  value: string | null;
  options: readonly { value: string; summary?: string | null }[];
  autoFocus?: boolean;
  editable: boolean;
  held: boolean;
  onCommit: (next: JsonValue) => boolean;
  onClose?: CloseField;
}) {
  const initialRef = useRef(value);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const current = value ?? "";
  const hasCurrent = options.some((item) => item.value === current);

  useEffect(() => {
    if (!autoFocus) return;
    triggerRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  return (
    <Select
      value={current}
      disabled={!editable || held}
      onValueChange={(nextValue) => onCommit(nextValue)}
    >
      <SelectTrigger
        ref={triggerRef}
        size="sm"
        aria-label={t`Value of ${fieldKey}`}
        onKeyDown={(event) => {
          if (event.key === "Escape" && onClose) {
            event.preventDefault();
            event.stopPropagation();
            if (value !== initialRef.current) onCommit(initialRef.current);
            onClose({ restoreFocus: true });
          }
        }}
        className="max-w-full min-w-0 gap-1.5 border-border-subtle px-2 py-0 text-xs text-foreground data-[size=sm]:h-6 max-md:data-[size=sm]:h-9"
      >
        <SelectValue placeholder={t`Choose…`} />
      </SelectTrigger>
      <SelectContent align="start">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} note={option.summary ?? undefined}>
            {option.value}
          </SelectItem>
        ))}
        {current && !hasCurrent ? <SelectItem value={current}>{current}</SelectItem> : null}
      </SelectContent>
    </Select>
  );
}

function InlineEnumListField({
  items,
  options: knownOptions,
  editable,
  held,
  onCommit,
  onClose,
}: {
  items: readonly string[];
  options: readonly { value: string; summary?: string | null }[];
  editable: boolean;
  held: boolean;
  onCommit: (next: JsonValue) => boolean;
  onClose: CloseField;
}) {
  const initialRef = useRef(items);
  const containerRef = useRef<HTMLFieldSetElement | null>(null);
  const selected = new Set(items);
  const knownValues = new Set(knownOptions.map((option) => option.value));
  const extraValues = items.filter((item) => !knownValues.has(item));
  const options = [...knownOptions, ...extraValues.map((item) => ({ value: item, summary: null }))];

  useEffect(() => {
    containerRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({
      preventScroll: true,
    });
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (JSON.stringify(items) !== JSON.stringify(initialRef.current)) {
        onCommit([...initialRef.current]);
      }
      onClose({ restoreFocus: true });
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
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
      ref={containerRef}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      className="m-0 flex flex-wrap gap-1 border-0 p-0 py-0.5"
    >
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
    </fieldset>
  );
}

function InlineListField({
  editor,
  fieldKey,
  values,
  editable,
  held,
  onCommit,
  onClose,
}: {
  editor: Editor;
  fieldKey: string;
  values: readonly (string | number | boolean)[];
  editable: boolean;
  held: boolean;
  onCommit: (next: (string | number | boolean)[]) => boolean;
  onClose: CloseField;
}) {
  const initialRef = useRef(values);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const handleBlur = (event: FocusEvent<HTMLFieldSetElement>) => {
    if (
      event.relatedTarget instanceof HTMLElement &&
      event.relatedTarget.closest(
        "[data-radix-popper-content-wrapper], [role='dialog'], [role='menu'], [role='listbox']",
      )
    ) {
      return;
    }
    if (!isStayingInFieldRow(event.currentTarget, event.relatedTarget)) {
      onClose({ restoreFocus: false });
    }
  };

  return (
    <fieldset
      onBlur={handleBlur}
      className="m-0 rounded-md border border-border-subtle bg-ink-fill px-1.5 py-0.5 transition-colors focus-within:border-focus [&_input]:border-0 [&_input]:bg-transparent [&_input]:shadow-none [&_input]:outline-none [&_input]:ring-0"
    >
      <PropertyListField
        editor={editor}
        fieldKey={fieldKey}
        values={values}
        editable={editable}
        held={held}
        inputRef={(el) => {
          inputRef.current = el;
        }}
        onCommit={onCommit}
        onEmptyEnter={() => onClose({ restoreFocus: true })}
        onEmptyEscape={() => {
          if (JSON.stringify(values) !== JSON.stringify(initialRef.current)) {
            onCommit([...initialRef.current]);
          }
          onClose({ restoreFocus: true });
        }}
      />
    </fieldset>
  );
}
