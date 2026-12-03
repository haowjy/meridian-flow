import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { JsonValue } from "@meridian-flow/mars-schema";
import { Plus, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { DefinitionRow, FieldFindings, UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

function formatScalarValue(value: string | number | null): string {
  return value === null ? "" : String(value);
}

function parseScalarInput(raw: string, previous?: JsonValue): JsonValue {
  const trimmed = raw.trim();
  if (trimmed === "") return previous === null ? null : "";
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num) && (!Number.isInteger(num) || Number.isSafeInteger(num))) {
      return num;
    }
  }
  return raw;
}

function formatComplexPreview(value: JsonValue): string {
  return JSON.stringify(value);
}

export function AlsoInThisFile({
  reading,
  ownedKeys,
  findings,
  editable,
  held,
  flashed = false,
  write,
  onRevealKey,
}: {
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
  const [unaddressableKey, setUnaddressableKey] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const newKeyInputRef = useRef<HTMLInputElement | null>(null);

  if (extraEntries.length === 0 && !findings?.length && !editable) return null;

  const existingKeys = new Set(reading.frontmatter.map(([key]) => key));

  const commitValue = (key: string, nextValue: JsonValue): boolean => {
    if (held || !editable) return false;
    const ok = write([{ path: [key], value: nextValue }]);
    setUnaddressableKey(ok ? null : key);
    return ok;
  };

  const handleRemove = (key: string) => {
    if (held || !editable) return;
    const ok = write([{ path: [key], value: undefined }]);
    setUnaddressableKey(ok ? null : key);
  };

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
    if (!trimmedKey) {
      setAddError(t`Enter a field name.`);
      return;
    }
    if (ownedKeys.has(trimmedKey)) {
      setAddError(t`Already shown above.`);
      return;
    }
    if (existingKeys.has(trimmedKey)) {
      setAddError(t`Already in this file.`);
      return;
    }
    const ok = write([{ path: [trimmedKey], value: parseScalarInput(newValue) }]);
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
          <div key={key} data-extra-field={key}>
            <div className="group grid min-h-8 grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_auto] items-center gap-2 py-0.5 max-md:min-h-11 coarse:min-h-11">
              <button
                type="button"
                onClick={() => onRevealKey(key)}
                title={t`Edit ${key} in Markdown`}
                className="focus-ring max-w-full truncate rounded-xs text-left font-mono text-xs text-muted-foreground hover:text-foreground max-md:min-h-11 coarse:min-h-11"
              >
                {key}
              </button>

              {typeof value === "boolean" ? (
                <div className="flex items-center gap-2 px-1.5">
                  <Switch
                    aria-label={key}
                    checked={value}
                    disabled={!editable || held}
                    onCheckedChange={(checked) => commitValue(key, checked)}
                  />
                  <span className="font-mono text-xs text-muted-foreground">
                    {value ? "true" : "false"}
                  </span>
                </div>
              ) : value === null || typeof value === "string" || typeof value === "number" ? (
                <ExtraScalarInput
                  fieldKey={key}
                  value={value}
                  editable={editable}
                  held={held}
                  onCommit={(next) => commitValue(key, next)}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => onRevealKey(key)}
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
                  aria-label={t`Remove ${key}`}
                  onClick={() => handleRemove(key)}
                  className="focus-ring grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-ink-fill hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-not-allowed disabled:opacity-30 max-md:size-11 max-md:opacity-100 coarse:size-11 coarse:opacity-100"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              ) : (
                <span />
              )}
            </div>

            {unaddressableKey === key ? (
              <UnaddressableRowNotice onReveal={() => onRevealKey(key)} />
            ) : null}
          </div>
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
                  disabled={held}
                  placeholder={t`Field name`}
                  aria-label={t`Field name`}
                  onChange={(event) => {
                    setNewKey(event.target.value);
                    if (addError) setAddError(null);
                  }}
                  className="block w-full min-w-0 rounded-md border border-border-subtle bg-card px-2 py-1 font-mono text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-border focus:outline-2 focus:outline-focus focus:-outline-offset-1 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 coarse:min-h-11"
                />
                <input
                  type="text"
                  value={newValue}
                  disabled={held}
                  placeholder={t`Value`}
                  aria-label={t`Field value`}
                  onChange={(event) => {
                    setNewValue(event.target.value);
                    if (addError) setAddError(null);
                  }}
                  className="block w-full min-w-0 rounded-md border border-border-subtle bg-card px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-border focus:outline-2 focus:outline-focus focus:-outline-offset-1 disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 coarse:min-h-11"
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

function ExtraScalarInput({
  fieldKey,
  value,
  editable,
  held,
  onCommit,
}: {
  fieldKey: string;
  value: string | number | null;
  editable: boolean;
  held: boolean;
  onCommit: (next: JsonValue) => boolean;
}) {
  const formatted = formatScalarValue(value);
  const [draft, setDraft] = useState(formatted);
  const lastFormattedRef = useRef(formatted);
  if (lastFormattedRef.current !== formatted) {
    lastFormattedRef.current = formatted;
    setDraft(formatted);
  }

  const commit = () => {
    if (!editable || held) {
      setDraft(formatted);
      return;
    }
    const parsed = parseScalarInput(draft, value);
    if (Object.is(parsed, value)) {
      setDraft(formatted);
      return;
    }
    const ok = onCommit(parsed);
    if (!ok) setDraft(formatted);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setDraft(formatted);
      event.currentTarget.blur();
    }
  };

  return (
    <input
      type="text"
      value={draft}
      placeholder={value === null ? "null" : undefined}
      aria-label={fieldKey}
      readOnly={held}
      disabled={!editable}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={handleKeyDown}
      className="block w-full min-w-0 rounded-md border border-transparent bg-transparent px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground/70 hover:border-border-subtle focus:border-border focus:bg-card focus:outline-2 focus:outline-focus focus:-outline-offset-1 read-only:hover:border-transparent disabled:cursor-not-allowed disabled:opacity-60 max-md:min-h-11 coarse:min-h-11"
    />
  );
}
