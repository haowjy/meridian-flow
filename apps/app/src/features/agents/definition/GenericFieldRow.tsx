import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { JsonValue } from "@meridian/contracts/threads";
import type { Editor } from "@tiptap/core";
import { Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { PropertyListField } from "@/components/properties/PropertyListField";
import { PROPERTY_FIELD_CLASS } from "@/components/properties/property-field";
import { Switch } from "@/components/ui/switch";
import { inferPropertyKind, isPrimitiveList } from "@/core/properties/property-kind";
import { useSyncedTextField } from "@/core/properties/use-synced-text-field";
import type { PropertyChange, PropertyPath } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import { isPlainObject, summarizeGenericValue } from "./property-summaries";
import type { WriteField } from "./use-field-write";

function readValueAtPath(
  reading: ReadableDefinitionReading,
  path: PropertyPath,
): JsonValue | undefined {
  let current: JsonValue | undefined = reading.frontmatter.find(([k]) => k === path[0])?.[1];
  for (let i = 1; i < path.length; i += 1) {
    if (current === undefined || !isPlainObject(current)) return undefined;
    current = current[path[i]];
  }
  return current;
}

const INPUT_CLASS = cn(
  PROPERTY_FIELD_CLASS,
  "min-h-7 w-full border-border-subtle bg-background py-1 leading-4 text-foreground disabled:opacity-60 max-md:min-h-10",
);

/**
 * Catalog-ready generic row for any frontmatter key without a hand-made control.
 * Maps value shape to an inline editor; plain objects render inline as nested rows.
 */
export function GenericFieldRow({
  editor,
  path,
  label,
  value,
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
      flashed={flashed}
      indent={indent}
    >
      <GenericValueEditor
        editor={editor}
        path={path}
        value={value}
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
  editable,
  held,
  write,
  onCommit,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  value: JsonValue;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onCommit: (next: JsonValue) => boolean;
  onUnaddressable: (value: boolean) => void;
}) {
  if (isPlainObject(value)) {
    return (
      <NestedObjectEditor
        editor={editor}
        path={path}
        objectValue={value}
        editable={editable}
        held={held}
        write={write}
        onUnaddressable={onUnaddressable}
      />
    );
  }

  const kind = inferPropertyKind(value);
  const fieldKey = path[path.length - 1];

  if (kind === "boolean" && typeof value === "boolean") {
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

  if (kind === "number" && typeof value === "number") {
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

  if (kind === "list" && isPrimitiveList(value)) {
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

  if (value === null || typeof value === "string") {
    return (
      <GenericTextInput
        editor={editor}
        path={path}
        value={value}
        editable={editable}
        held={held}
        write={write}
        onUnaddressable={onUnaddressable}
      />
    );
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

function NestedObjectEditor({
  editor,
  path,
  objectValue,
  editable,
  held,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  objectValue: Record<string, JsonValue>;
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
    const ok = write([{ kind: "set", path: childPath, value: "" }], { discrete: true });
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
  editable,
  held,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  path: PropertyPath;
  value: string | null;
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
      rows={1}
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
