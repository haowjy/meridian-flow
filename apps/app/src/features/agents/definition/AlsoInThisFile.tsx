import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { JsonValue } from "@meridian-flow/mars-schema";
import type { Editor } from "@tiptap/core";
import { Plus, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { DefinitionRow, FieldFindings, UnaddressableRowNotice } from "./DefinitionRow";
import { DEFINITION_INPUT_BASE } from "./DefinitionTextField";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";
import { handleDefinitionUndoKeyDown, useSyncedTextField } from "./use-synced-text-field";

const EXTRA_INPUT_CLASS = cn(
  DEFINITION_INPUT_BASE,
  "w-full min-w-0 text-xs max-md:min-h-11 coarse:min-h-11",
);

const ADD_INPUT_CLASS = cn(
  DEFINITION_INPUT_BASE,
  "w-full min-w-0 border-border-subtle bg-card text-xs max-md:min-h-11 coarse:min-h-11",
);

function parseNumberInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function formatComplexPreview(value: JsonValue): string {
  return JSON.stringify(value);
}

export function AlsoInThisFile({
  editor,
  reading,
  ownedKeys,
  findings,
  editable,
  held,
  flashed = false,
  write,
  onRevealKey,
}: {
  editor: Editor;
  reading: ReadableDefinitionReading;
  ownedKeys: ReadonlySet<string>;
  findings?: readonly AgentFinding[];
  editable: boolean;
  held: boolean;
  flashed?: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const extraEntries = reading.frontmatter.filter(([key]) => !ownedKeys.has(key));
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const newKeyInputRef = useRef<HTMLInputElement | null>(null);

  if (extraEntries.length === 0 && !findings?.length && !editable) return null;

  const existingKeys = new Set(reading.frontmatter.map(([key]) => key));

  const cancelAdd = () => {
    setAdding(false);
    setNewKey("");
    setNewValue("");
    setAddError(null);
    requestAnimationFrame(() => addButtonRef.current?.focus());
  };

  const handleAddSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (held || !editable) return;
    const trimmedKey = newKey.trim();
    if (!trimmedKey) return;
    if (ownedKeys.has(trimmedKey)) {
      setAddError(t`Already shown above.`);
      return;
    }
    if (existingKeys.has(trimmedKey)) {
      setAddError(t`Already in this file.`);
      return;
    }
    const ok = write([{ path: [trimmedKey], value: newValue }]);
    if (!ok) {
      setAddError(t`Couldn't add this field here. Edit in Markdown instead.`);
      return;
    }
    setAdding(false);
    setNewKey("");
    setNewValue("");
    setAddError(null);
  };

  return (
    <DefinitionRow label={<Trans>Also in this file</Trans>} fieldId="other" flashed={flashed}>
      <div className="flex flex-col">
        {extraEntries.map(([key, value]) => (
          <ExtraRow
            key={key}
            editor={editor}
            fieldKey={key}
            value={value}
            editable={editable}
            held={held}
            write={write}
            onRevealKey={onRevealKey}
          />
        ))}

        {editable ? (
          adding ? (
            <form
              onSubmit={handleAddSubmit}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancelAdd();
                }
              }}
              className={cn(extraEntries.length > 0 && "mt-1")}
            >
              <div className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_auto] items-center gap-1.5 py-0.5 max-sm:grid-cols-1">
                <input
                  ref={newKeyInputRef}
                  type="text"
                  value={newKey}
                  readOnly={held}
                  placeholder={t`Field name`}
                  aria-label={t`Field name`}
                  onChange={(event) => {
                    setNewKey(event.target.value);
                    if (addError) setAddError(null);
                  }}
                  className={cn(ADD_INPUT_CLASS, "font-mono")}
                />
                <input
                  type="text"
                  value={newValue}
                  readOnly={held}
                  placeholder={t`Value`}
                  aria-label={t`Field value`}
                  onChange={(event) => {
                    setNewValue(event.target.value);
                    if (addError) setAddError(null);
                  }}
                  className={ADD_INPUT_CLASS}
                />
                <div className="flex items-center gap-1 max-sm:justify-end">
                  <button
                    type="submit"
                    disabled={held || !newKey.trim()}
                    className="focus-ring inline-flex h-7 items-center rounded-md bg-ink-fill-strong px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-ink-fill disabled:cursor-not-allowed disabled:opacity-40 max-md:min-h-11 max-md:px-3 coarse:min-h-11 coarse:px-3"
                  >
                    <Trans>Add</Trans>
                  </button>
                  <button
                    type="button"
                    aria-label={t`Cancel adding field`}
                    onClick={cancelAdd}
                    className="focus-ring grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-ink-fill hover:text-foreground max-md:size-11 coarse:size-11"
                  >
                    <X aria-hidden className="size-3.5" />
                  </button>
                </div>
              </div>
              {addError ? (
                <p className="mt-1 text-xs leading-4 text-warning-ink">{addError}</p>
              ) : null}
            </form>
          ) : (
            <div className={cn(extraEntries.length > 0 && "mt-1", "flex items-center")}>
              <button
                ref={addButtonRef}
                type="button"
                disabled={held}
                onClick={() => {
                  setAddError(null);
                  setAdding(true);
                  requestAnimationFrame(() => newKeyInputRef.current?.focus());
                }}
                className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11 max-md:px-2.5 coarse:min-h-11 coarse:px-2.5"
              >
                <Plus aria-hidden className="size-3" />
                <span>
                  <Trans>Add field</Trans>
                </span>
              </button>
            </div>
          )
        ) : null}
      </div>
      <FieldFindings findings={findings} />
    </DefinitionRow>
  );
}

function ExtraRow({
  editor,
  fieldKey,
  value,
  editable,
  held,
  write,
  onRevealKey,
}: {
  editor: Editor;
  fieldKey: string;
  value: JsonValue;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
}) {
  const [unaddressable, setUnaddressable] = useState(false);
  const [invalidNumber, setInvalidNumber] = useState(false);
  const [prevValue, setPrevValue] = useState(value);
  if (!Object.is(prevValue, value)) {
    setPrevValue(value);
    if (invalidNumber) setInvalidNumber(false);
  }

  const commitValue = (nextValue: JsonValue): boolean => {
    if (held || !editable) return false;
    const ok = write([{ path: [fieldKey], value: nextValue }]);
    setUnaddressable(!ok);
    return ok;
  };

  const handleRemove = () => {
    if (held || !editable) return;
    const ok = write([{ path: [fieldKey], value: undefined }]);
    setUnaddressable(!ok);
  };

  return (
    <div data-extra-field={fieldKey}>
      <div className="group grid min-h-8 grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_auto] items-center gap-2 py-0.5 max-md:min-h-11 coarse:min-h-11">
        <button
          type="button"
          onClick={() => onRevealKey(fieldKey)}
          title={t`Edit ${fieldKey} in Markdown`}
          className="focus-ring max-w-full truncate rounded-xs text-left font-mono text-xs text-muted-foreground hover:text-foreground max-md:min-h-11 coarse:min-h-11"
        >
          {fieldKey}
        </button>

        {typeof value === "boolean" ? (
          <div className="flex items-center gap-2 px-1.5">
            <Switch
              aria-label={t`Value of ${fieldKey}`}
              checked={value}
              disabled={!editable}
              aria-readonly={held || undefined}
              onCheckedChange={(checked) => commitValue(checked)}
            />
            <span className="font-mono text-xs text-muted-foreground">
              {value ? "true" : "false"}
            </span>
          </div>
        ) : value === null || typeof value === "string" ? (
          <ExtraStringInput
            editor={editor}
            fieldKey={fieldKey}
            value={value}
            editable={editable}
            held={held}
            write={write}
            onUnaddressable={setUnaddressable}
          />
        ) : typeof value === "number" ? (
          <ExtraNumberInput
            editor={editor}
            fieldKey={fieldKey}
            value={value}
            editable={editable}
            held={held}
            invalid={invalidNumber}
            onInvalidChange={setInvalidNumber}
            onCommit={commitValue}
          />
        ) : (
          <button
            type="button"
            onClick={() => onRevealKey(fieldKey)}
            className="focus-ring flex min-w-0 items-center justify-between gap-2 rounded-md border border-transparent px-2 py-1 text-left font-mono text-xs text-muted-foreground transition-colors hover:border-border-subtle hover:text-foreground max-md:min-h-11 coarse:min-h-11"
          >
            <span className="truncate">{formatComplexPreview(value)}</span>
            <span className="shrink-0 font-sans text-[0.6875rem] underline decoration-border underline-offset-2">
              <Trans>Edit in Markdown</Trans>
            </span>
          </button>
        )}

        {editable ? (
          <button
            type="button"
            disabled={held}
            aria-label={t`Remove ${fieldKey}`}
            onClick={handleRemove}
            className="focus-ring grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-ink-fill hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-not-allowed disabled:opacity-30 max-md:size-11 max-md:opacity-100 coarse:size-11 coarse:opacity-100"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        ) : (
          <span />
        )}
      </div>

      {invalidNumber ? (
        <p className="mt-1 text-xs leading-4 text-warning-ink">
          <Trans>Enter a number, or</Trans>{" "}
          <button
            type="button"
            onClick={() => onRevealKey(fieldKey)}
            className="focus-ring rounded-xs underline underline-offset-2 hover:text-foreground"
          >
            <Trans>Edit in Markdown</Trans>
          </button>
        </p>
      ) : unaddressable ? (
        <UnaddressableRowNotice onReveal={() => onRevealKey(fieldKey)} />
      ) : null}
    </div>
  );
}

function ExtraStringInput({
  editor,
  fieldKey,
  value,
  editable,
  held,
  write,
  onUnaddressable,
}: {
  editor: Editor;
  fieldKey: string;
  value: string | null;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onUnaddressable: (unaddressable: boolean) => void;
}) {
  const stringValue = value ?? "";
  const handlers = useSyncedTextField<HTMLInputElement>({
    editor,
    read: (latest) => {
      const current = latest.frontmatter.find(([key]) => key === fieldKey)?.[1];
      return typeof current === "string" ? current : "";
    },
    changes: (latest, next) => {
      const current = latest.frontmatter.find(([key]) => key === fieldKey)?.[1];
      return [{ path: [fieldKey], value: current === null && next === "" ? null : next }];
    },
    value: stringValue,
    write,
    onUnaddressable,
  });

  return (
    <input
      {...handlers}
      type="text"
      defaultValue={stringValue}
      placeholder={value === null ? "null" : undefined}
      aria-label={t`Value of ${fieldKey}`}
      readOnly={held}
      disabled={!editable}
      className={EXTRA_INPUT_CLASS}
    />
  );
}

function ExtraNumberInput({
  editor,
  fieldKey,
  value,
  editable,
  held,
  invalid,
  onInvalidChange,
  onCommit,
}: {
  editor: Editor;
  fieldKey: string;
  value: number;
  editable: boolean;
  held: boolean;
  invalid: boolean;
  onInvalidChange: (invalid: boolean) => void;
  onCommit: (next: number) => boolean;
}) {
  const formatted = String(value);
  const [draft, setDraft] = useState(formatted);
  const [prevFormatted, setPrevFormatted] = useState(formatted);
  if (prevFormatted !== formatted) {
    setPrevFormatted(formatted);
    setDraft(formatted);
  }

  const commit = (): boolean => {
    if (!editable || held) {
      setDraft(formatted);
      onInvalidChange(false);
      return true;
    }
    if (draft === formatted) {
      onInvalidChange(false);
      return true;
    }
    const parsed = parseNumberInput(draft);
    if (parsed === null) {
      onInvalidChange(true);
      return false;
    }
    if (Object.is(parsed, value)) {
      setDraft(formatted);
      onInvalidChange(false);
      return true;
    }
    const ok = onCommit(parsed);
    onInvalidChange(false);
    if (!ok) setDraft(formatted);
    return true;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (commit()) event.currentTarget.blur();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setDraft(formatted);
      onInvalidChange(false);
      event.currentTarget.blur();
      return;
    }
    if (draft === formatted) {
      handleDefinitionUndoKeyDown(editor, event, false);
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft}
      aria-label={t`Value of ${fieldKey}`}
      aria-invalid={invalid || undefined}
      readOnly={held}
      disabled={!editable}
      onChange={(event) => {
        setDraft(event.target.value);
        if (invalid) onInvalidChange(false);
      }}
      onBlur={commit}
      onKeyDown={handleKeyDown}
      className={EXTRA_INPUT_CLASS}
    />
  );
}
