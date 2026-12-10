import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SpacePropertySuggestions } from "@meridian/contracts";
import type { JsonValue } from "@meridian/contracts/threads";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import type { Editor } from "@tiptap/core";
import { Plus, X } from "lucide-react";
import {
  type KeyboardEvent,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Switch } from "@/components/ui/switch";
import {
  convertPropertyValue,
  defaultValueForNewProperty,
  inferPropertyKind,
  isPrimitiveList,
  valueFromFirstText,
} from "@/core/properties/property-kind";
import {
  handleEditorUndoKeyDown,
  isEditorUndoKey,
  useSyncedTextField,
} from "@/core/properties/use-synced-text-field";
import { type PropertyChange, propertyAsYaml } from "@/core/properties/yaml-write";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { PropertyKindIcon } from "./PropertyKindIcon";
import { PropertyListField } from "./PropertyListField";
import { PropertyMenu } from "./PropertyMenu";
import { MobileSuggestionSheet, PropertySuggestionInput } from "./PropertySuggestionPopover";

export type PropertyEntry = readonly [key: string, value: JsonValue];

export type PropertiesWrite = (
  build: (latest: readonly PropertyEntry[]) => readonly PropertyChange[],
  options?: { discrete?: boolean },
) => boolean;

export type PropertiesFormHandle = {
  focusFirst: () => void;
  startAdd: () => void;
};

const ROW_INPUT_CLASS =
  "focus-ring min-h-7 w-full min-w-0 rounded-sm border border-transparent bg-transparent px-1.5 py-1 text-xs leading-4 text-foreground placeholder:text-muted-foreground transition-colors hover:bg-ink-fill focus:border-focus focus:bg-ink-fill disabled:cursor-default disabled:opacity-60 max-md:min-h-10 coarse:min-h-10 aria-invalid:border-warning-ink aria-invalid:focus:border-warning-ink aria-invalid:[--focus-ring-color:var(--color-warning-ink)]";

const KEY_INPUT_CLASS =
  "focus-ring min-h-7 w-full min-w-0 truncate rounded-sm border border-transparent bg-transparent px-1.5 py-1 text-xs leading-4 text-muted-foreground placeholder:text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus:border-focus focus:bg-ink-fill focus:text-foreground disabled:cursor-default max-md:min-h-10 coarse:min-h-10 aria-invalid:border-warning-ink aria-invalid:focus:border-warning-ink aria-invalid:[--focus-ring-color:var(--color-warning-ink)]";

function parseNumberInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export function PropertiesForm({
  editor,
  entries,
  editable,
  held = false,
  allowRename = true,
  suggestions,
  reservedKeys,
  addLabel,
  formRef,
  onCancelEmptyAdd,
  onRemoveLast,
  onExitDown,
  onExitEscape,
  onRevealKey,
  write,
}: {
  editor: Editor;
  entries: readonly PropertyEntry[];
  editable: boolean;
  held?: boolean;
  allowRename?: boolean;
  suggestions?: SpacePropertySuggestions;
  reservedKeys?: ReadonlySet<string>;
  addLabel?: string;
  formRef?: Ref<PropertiesFormHandle>;
  onCancelEmptyAdd?: () => void;
  onRemoveLast?: () => void;
  onExitDown?: () => void;
  onExitEscape?: () => void;
  onRevealKey?: (key: string) => void;
  write: PropertiesWrite;
}) {
  const [adding, setAdding] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [pendingFocusKey, setPendingFocusKey] = useState<string | null>(null);
  const [mobileAddSheet, setMobileAddSheet] = useState(false);
  const firstFocusElRef = useRef<HTMLElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const newKeyInputRef = useRef<HTMLInputElement | null>(null);
  const valueRefs = useRef(new Map<string, HTMLElement>());
  const phoneSheet = usePhoneSheet();
  const listSuggestions = useMemo(
    () => new Map(suggestions?.listValues),
    [suggestions?.listValues],
  );

  const existingKeys = useMemo(() => {
    const keys = new Set(entries.map(([key]) => key));
    if (reservedKeys) {
      for (const key of reservedKeys) keys.add(key);
    }
    return keys;
  }, [entries, reservedKeys]);

  const startAdd = useCallback(() => {
    if (!editable || held) return;
    setNewKey("");
    if (phoneSheet && (suggestions?.keys.length ?? 0) > 0) {
      setMobileAddSheet(true);
    } else {
      setAdding(true);
      requestAnimationFrame(() => newKeyInputRef.current?.focus());
    }
  }, [editable, held, phoneSheet, suggestions?.keys.length]);

  const focusFirst = useCallback(() => {
    firstFocusElRef.current?.focus();
  }, []);

  useImperativeHandle(formRef, () => ({ focusFirst, startAdd }), [focusFirst, startAdd]);

  useEffect(() => {
    if (!pendingFocusKey) return;
    const target = valueRefs.current.get(pendingFocusKey);
    if (target) {
      target.focus();
      setPendingFocusKey(null);
    }
  }, [entries, pendingFocusKey]);

  const bindFirstFocus = useCallback((el: HTMLElement | null) => {
    firstFocusElRef.current = el;
  }, []);

  const cancelAdd = () => {
    setAdding(false);
    setNewKey("");
    if (entries.length === 0) {
      onCancelEmptyAdd?.();
    } else {
      requestAnimationFrame(() => addButtonRef.current?.focus());
    }
  };

  const commitNewProperty = (rawName: string): boolean => {
    if (!editable || held) return false;
    const trimmed = rawName.trim();
    if (!trimmed || existingKeys.has(trimmed)) return false;
    const initialValue = defaultValueForNewProperty(trimmed, listSuggestions);
    const ok = write(() => [{ kind: "set", path: [trimmed], value: initialValue }], {
      discrete: true,
    });
    if (!ok) return false;
    setAdding(false);
    setNewKey("");
    setPendingFocusKey(trimmed);
    return true;
  };

  const pasteProperties = async () => {
    if (!editable || held) return;
    const read = readFrontmatter(await navigator.clipboard.readText());
    if (!read.readable) return;
    const pasted = Object.entries(read.properties).filter(([key]) => !reservedKeys?.has(key));
    if (pasted.length === 0) return;
    write(() => pasted.map(([key, value]) => ({ kind: "set", path: [key], value })), {
      discrete: true,
    });
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    // React bubbles keys from portalled menus and sheets here too; those keep their own keys.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (event.key === "Escape" && onExitEscape) {
      event.preventDefault();
      onExitEscape();
      return;
    }
    if (event.key === "ArrowDown" && onExitDown) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("[data-exit-down]")) {
        event.preventDefault();
        onExitDown();
        return;
      }
    }
    handleEditorUndoKeyDown(editor, event, false);
  };

  return (
    <fieldset
      className="@container/properties m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0"
      onKeyDown={handleFormKeyDown}
    >
      {entries.map(([key, value], index) => {
        const isFirst = index === 0;
        const isLast = index === entries.length - 1 && !adding;
        return (
          <PropertyRow
            key={key}
            editor={editor}
            fieldKey={key}
            value={value}
            existingKeys={existingKeys}
            keySuggestions={suggestions?.keys}
            listSuggestions={listSuggestions.get(key)}
            editable={editable}
            held={held}
            allowRename={allowRename}
            isLast={isLast}
            firstFocusRef={isFirst ? bindFirstFocus : undefined}
            bindValueRef={(el) => {
              if (el) valueRefs.current.set(key, el);
              else valueRefs.current.delete(key);
            }}
            onRemove={() => {
              if (!editable || held) return;
              if (entries.length === 1 && onRemoveLast) {
                onRemoveLast();
                return;
              }
              if (!write(() => [{ kind: "remove", path: [key] }], { discrete: true })) return;
              // Focus sat in the removed row; keep it in the form so Undo and the keyboard still reach it.
              const neighbor = (entries[index + 1] ?? entries[index - 1])?.[0];
              requestAnimationFrame(() => {
                const target = neighbor ? valueRefs.current.get(neighbor) : undefined;
                (target ?? addButtonRef.current)?.focus();
              });
            }}
            onPaste={pasteProperties}
            onRevealKey={onRevealKey}
            write={write}
          />
        );
      })}

      {editable && adding ? (
        <NewPropertyRow
          editor={editor}
          value={newKey}
          existingKeys={existingKeys}
          keySuggestions={suggestions?.keys ?? []}
          held={held}
          inputRef={(el) => {
            newKeyInputRef.current = el;
            if (entries.length === 0) bindFirstFocus(el);
          }}
          onChange={setNewKey}
          onCommit={commitNewProperty}
          onCancel={cancelAdd}
        />
      ) : null}

      {editable && !adding ? (
        <div className={cn(entries.length > 0 && "mt-1", "flex items-center")}>
          <button
            ref={(el) => {
              addButtonRef.current = el;
              if (entries.length === 0) bindFirstFocus(el);
            }}
            type="button"
            data-exit-down=""
            disabled={held}
            onClick={startAdd}
            className="focus-ring inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-10 max-md:px-2.5 coarse:min-h-10 coarse:px-2.5"
          >
            <Plus aria-hidden className="size-3.5" />
            <span>{addLabel ?? t`Add property`}</span>
          </button>
        </div>
      ) : null}

      {phoneSheet ? (
        <MobileSuggestionSheet
          open={mobileAddSheet}
          onOpenChange={setMobileAddSheet}
          title={addLabel ?? t`Add property`}
          placeholder={t`Property name`}
          suggestions={suggestions?.keys ?? []}
          exclude={existingKeys}
          query={newKey}
          onQueryChange={setNewKey}
          onSelect={(picked) => {
            commitNewProperty(picked);
          }}
        />
      ) : null}
    </fieldset>
  );
}

function NewPropertyRow({
  editor,
  value,
  existingKeys,
  keySuggestions,
  held,
  inputRef,
  onChange,
  onCommit,
  onCancel,
}: {
  editor: Editor;
  value: string;
  existingKeys: ReadonlySet<string>;
  keySuggestions: readonly string[];
  held: boolean;
  inputRef: (el: HTMLInputElement | null) => void;
  onChange: (next: string) => void;
  onCommit: (name: string) => boolean;
  onCancel: () => void;
}) {
  const duplicateId = useId();
  const trimmed = value.trim();
  const duplicate = Boolean(trimmed) && existingKeys.has(trimmed);

  return (
    <div
      data-property-new-row
      data-exit-down=""
      className="grid min-h-8 grid-cols-[minmax(7.5rem,11rem)_minmax(0,1fr)_auto] items-center gap-1.5 py-0.5 @max-sm/properties:grid-cols-[minmax(0,1fr)_auto]"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <PropertyKindIcon kind="text" className="mx-[5px]" />
        <PropertySuggestionInput
          editor={editor}
          value={value}
          onChange={onChange}
          suggestions={keySuggestions}
          exclude={existingKeys}
          initiallyOpen
          listboxLabel={t`Property name suggestions`}
          inputRef={inputRef}
          readOnly={held}
          aria-label={t`Property name`}
          aria-invalid={duplicate || undefined}
          aria-describedby={duplicate ? duplicateId : undefined}
          placeholder={t`Property name`}
          onSelect={onCommit}
          onBlur={() => {
            if (!trimmed) onCancel();
            else if (!duplicate) onCommit(trimmed);
          }}
          onKeyDown={(event, { highlighted }) => {
            if (event.key === "Enter" || event.key === "Tab") {
              const picked = highlighted ?? (trimmed && !duplicate ? trimmed : undefined);
              if (picked) {
                event.preventDefault();
                onCommit(picked);
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                return;
              }
            }
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
              return;
            }
            if (value !== "" && isEditorUndoKey(event)) {
              event.stopPropagation();
            }
          }}
          className={cn(KEY_INPUT_CLASS, "border-border-subtle bg-ink-fill text-foreground")}
        />
      </div>
      <span
        id={duplicate ? duplicateId : undefined}
        role={duplicate ? "status" : undefined}
        className={cn(
          "px-1.5 text-xs text-warning-ink",
          duplicate
            ? "@max-sm/properties:col-span-2 @max-sm/properties:pl-5"
            : "@max-sm/properties:hidden",
        )}
      >
        {duplicate ? <Trans>Already used</Trans> : null}
      </span>
      <button
        type="button"
        aria-label={t`Cancel adding property`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onCancel}
        className="focus-ring grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-ink-fill hover:text-foreground max-md:size-10 coarse:size-10"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

function PropertyRow({
  editor,
  fieldKey,
  value,
  existingKeys,
  keySuggestions,
  listSuggestions,
  editable,
  held,
  allowRename,
  isLast,
  firstFocusRef,
  bindValueRef,
  onRemove,
  onPaste,
  onRevealKey,
  write,
}: {
  editor: Editor;
  fieldKey: string;
  value: JsonValue;
  existingKeys: ReadonlySet<string>;
  keySuggestions?: readonly string[];
  listSuggestions?: readonly string[];
  editable: boolean;
  held: boolean;
  allowRename: boolean;
  isLast: boolean;
  firstFocusRef?: (el: HTMLElement | null) => void;
  bindValueRef: (el: HTMLElement | null) => void;
  onRemove: () => void;
  onPaste: () => void;
  onRevealKey?: (key: string) => void;
  write: PropertiesWrite;
}) {
  // A text field keeps its control while the writer types, even once the text reads as a date.
  const [typingText, setTypingText] = useState(false);
  const kind = typingText && typeof value === "string" ? "text" : inferPropertyKind(value);
  const [unaddressable, setUnaddressable] = useState(false);
  const [duplicateRename, setDuplicateRename] = useState(false);
  const duplicateId = useId();

  const commitValue = (nextValue: JsonValue): boolean => {
    if (held || !editable) return false;
    const ok = write(() => [{ kind: "set", path: [fieldKey], value: nextValue }], {
      discrete: true,
    });
    if (onRevealKey) setUnaddressable(!ok);
    return ok;
  };

  const commitRename = (nextKey: string): boolean => {
    if (held || !editable || !allowRename) return false;
    const ok = write(() => [{ kind: "rename", from: fieldKey, to: nextKey }], {
      discrete: true,
    });
    if (onRevealKey) setUnaddressable(!ok);
    return ok;
  };

  const copy = () => navigator.clipboard.writeText(propertyAsYaml(fieldKey, value));

  return (
    <div data-property-row={fieldKey} data-exit-down={isLast ? "" : undefined}>
      <div className="grid min-h-8 grid-cols-[minmax(7.5rem,11rem)_minmax(0,1fr)] items-center gap-1.5 py-0.5 @max-sm/properties:grid-cols-1">
        <div className="flex min-w-0 items-center gap-1">
          {editable ? (
            <PropertyMenu
              fieldKey={fieldKey}
              value={value}
              kind={kind}
              held={held}
              onPickKind={(next) => commitValue(convertPropertyValue(value, next))}
              onCut={async () => {
                await copy();
                onRemove();
              }}
              onCopy={copy}
              onPaste={onPaste}
              onRemove={onRemove}
            />
          ) : (
            <PropertyKindIcon kind={kind} fieldKey={fieldKey} className="mx-[5px]" />
          )}
          {editable && allowRename && kind !== "complex" ? (
            <PropertyKeyInput
              editor={editor}
              fieldKey={fieldKey}
              existingKeys={existingKeys}
              keySuggestions={keySuggestions ?? []}
              held={held}
              inputRef={firstFocusRef}
              duplicateId={duplicateId}
              onDuplicateChange={setDuplicateRename}
              onCommit={commitRename}
            />
          ) : onRevealKey ? (
            <button
              ref={firstFocusRef}
              type="button"
              onClick={() => onRevealKey(fieldKey)}
              title={t`Edit ${fieldKey} in Markdown`}
              className="focus-ring max-w-full truncate rounded-xs text-left font-mono text-xs text-muted-foreground hover:text-foreground max-md:min-h-10 coarse:min-h-10"
            >
              {fieldKey}
            </button>
          ) : (
            <span className="truncate px-1.5 text-xs text-muted-foreground">{fieldKey}</span>
          )}
        </div>

        <div className="min-w-0 @max-sm/properties:pl-6">
          {kind === "boolean" && typeof value === "boolean" ? (
            <div className="flex items-center px-1.5 py-0.5">
              <Switch
                ref={bindValueRef}
                aria-label={t`Value of ${fieldKey}`}
                checked={value}
                disabled={!editable}
                aria-readonly={held || undefined}
                onCheckedChange={(checked) => commitValue(checked)}
              />
            </div>
          ) : kind === "list" && isPrimitiveList(value) ? (
            <PropertyListField
              editor={editor}
              fieldKey={fieldKey}
              values={value}
              suggestions={listSuggestions}
              editable={editable}
              held={held}
              inputRef={bindValueRef}
              onCommit={commitValue}
            />
          ) : (kind === "date" || kind === "datetime") && typeof value === "string" ? (
            <PropertyDateInput
              withTime={kind === "datetime"}
              fieldKey={fieldKey}
              value={value}
              editable={editable}
              held={held}
              inputRef={bindValueRef}
              onCommit={commitValue}
            />
          ) : kind === "number" && typeof value === "number" ? (
            <PropertyNumberInput
              fieldKey={fieldKey}
              value={value}
              editable={editable}
              held={held}
              inputRef={bindValueRef}
              onCommit={commitValue}
            />
          ) : kind === "text" && (value === null || typeof value === "string") ? (
            <PropertyTextInput
              editor={editor}
              fieldKey={fieldKey}
              value={value}
              editable={editable}
              held={held}
              inputRef={bindValueRef}
              write={write}
              onTypingChange={setTypingText}
              onUnaddressable={onRevealKey ? setUnaddressable : undefined}
            />
          ) : onRevealKey ? (
            <button
              type="button"
              onClick={() => onRevealKey(fieldKey)}
              className="focus-ring flex w-full min-w-0 items-center justify-between gap-2 rounded-sm border border-transparent px-1.5 py-1 text-left font-mono text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground max-md:min-h-10 coarse:min-h-10"
            >
              <span className="truncate">{JSON.stringify(value)}</span>
              <span className="shrink-0 font-sans text-[0.6875rem] underline decoration-border underline-offset-2">
                <Trans>Edit in Markdown</Trans>
              </span>
            </button>
          ) : (
            <span className="block truncate px-1.5 py-1 text-xs text-muted-foreground">
              <Trans>An Agent can change this</Trans>
            </span>
          )}
        </div>
      </div>

      {duplicateRename ? (
        <p
          id={duplicateId}
          role="status"
          className="mt-0.5 pl-5 text-xs leading-4 text-warning-ink"
        >
          <Trans>Already used</Trans>
        </p>
      ) : null}

      {unaddressable && onRevealKey ? (
        <p className="mt-0.5 pl-5 text-xs leading-4 text-warning-ink">
          <button
            type="button"
            onClick={() => onRevealKey(fieldKey)}
            className="focus-ring rounded-xs underline underline-offset-2 hover:text-foreground"
          >
            <Trans>Edit in Markdown</Trans>
          </button>
        </p>
      ) : null}
    </div>
  );
}

function PropertyKeyInput({
  editor,
  fieldKey,
  existingKeys,
  keySuggestions,
  held,
  inputRef,
  duplicateId,
  onDuplicateChange,
  onCommit,
}: {
  editor: Editor;
  fieldKey: string;
  existingKeys: ReadonlySet<string>;
  keySuggestions: readonly string[];
  held: boolean;
  inputRef?: (el: HTMLElement | null) => void;
  duplicateId: string;
  onDuplicateChange: (duplicate: boolean) => void;
  onCommit: (nextKey: string) => boolean;
}) {
  const [draft, setDraft] = useState(fieldKey);
  const committedRef = useRef(false);

  const isDuplicateOf = (candidate: string) => {
    const trimmed = candidate.trim();
    return Boolean(trimmed) && trimmed !== fieldKey && existingKeys.has(trimmed);
  };
  const isDuplicate = isDuplicateOf(draft);

  // Other keys change under a held draft too (an Agent's edit), so the row's message follows.
  useEffect(() => {
    onDuplicateChange(isDuplicate);
  }, [isDuplicate, onDuplicateChange]);

  const tryCommit = (candidate: string) => {
    const next = candidate.trim();
    if (!next) {
      setDraft(fieldKey); // A property can't lose its name; Remove is in its menu.
      return;
    }
    if (next === fieldKey) return;
    if (existingKeys.has(next)) return; // Keep local until unique; never lose input.
    onCommit(next);
  };

  return (
    <PropertySuggestionInput
      editor={editor}
      value={draft}
      onChange={setDraft}
      suggestions={keySuggestions}
      exclude={existingKeys}
      listboxLabel={t`Suggestions for ${fieldKey}`}
      inputRef={inputRef}
      readOnly={held}
      aria-label={t`Name of ${fieldKey}`}
      aria-invalid={isDuplicate || undefined}
      aria-describedby={isDuplicate ? duplicateId : undefined}
      onSelect={(picked) => {
        setDraft(picked);
        tryCommit(picked);
      }}
      onBlur={() => {
        if (committedRef.current) committedRef.current = false;
        else tryCommit(draft);
      }}
      onKeyDown={(event, { highlighted, close }) => {
        if (event.key === "Enter") {
          event.preventDefault();
          const picked = highlighted ?? draft;
          setDraft(picked);
          tryCommit(picked);
          close();
          // The blur below would otherwise commit the stale draft a second time.
          committedRef.current = true;
          event.currentTarget.blur();
          return;
        }
        if (event.key === "Escape" && draft !== fieldKey) {
          event.preventDefault();
          setDraft(fieldKey);
          return;
        }
        if (draft !== fieldKey && isEditorUndoKey(event)) {
          event.stopPropagation();
        }
      }}
      className={KEY_INPUT_CLASS}
    />
  );
}

function PropertyTextInput({
  editor,
  fieldKey,
  value,
  editable,
  held,
  inputRef,
  write,
  onTypingChange,
  onUnaddressable,
}: {
  editor: Editor;
  fieldKey: string;
  value: string | null;
  editable: boolean;
  held: boolean;
  inputRef?: (el: HTMLTextAreaElement | null) => void;
  write: PropertiesWrite;
  onTypingChange: (typing: boolean) => void;
  onUnaddressable?: (unaddressable: boolean) => void;
}) {
  const stringValue = value ?? "";
  const startedEmptyRef = useRef(false);
  const { ref, onKeyDown, onFocus, onBlur, ...handlers } = useSyncedTextField<
    HTMLTextAreaElement,
    readonly PropertyEntry[],
    readonly PropertyChange[]
  >({
    editor,
    read: (latest) => {
      const current = latest.find(([key]) => key === fieldKey)?.[1];
      return typeof current === "string" ? current : "";
    },
    changes: (latest, next) => {
      const current = latest.find(([key]) => key === fieldKey)?.[1];
      return [
        {
          kind: "set",
          path: [fieldKey],
          value: current === null && next === "" ? null : next,
        },
      ];
    },
    value: stringValue,
    write,
    onUnaddressable,
  });

  // A textarea, so a value with line breaks shows and edits them instead of losing them.
  return (
    <textarea
      {...handlers}
      ref={(el) => {
        ref.current = el;
        inputRef?.(el);
      }}
      rows={1}
      defaultValue={stringValue}
      placeholder={t`Empty`}
      aria-label={t`Value of ${fieldKey}`}
      readOnly={held}
      disabled={!editable}
      onFocus={() => {
        startedEmptyRef.current = stringValue === "";
        onTypingChange(true);
        onFocus();
      }}
      onBlur={() => {
        if (startedEmptyRef.current && editable && !held) {
          write(
            (latest) => {
              const current = latest.find(([key]) => key === fieldKey)?.[1];
              const first = typeof current === "string" ? valueFromFirstText(current) : current;
              return typeof first === "string" || first === undefined
                ? []
                : [{ kind: "set", path: [fieldKey], value: first }];
            },
            { discrete: false },
          );
        }
        onTypingChange(false);
        onBlur();
      }}
      onKeyDown={(event) => {
        const el = event.currentTarget;
        if (event.key === "Enter" && !event.shiftKey && !el.value.includes("\n")) {
          // Shift+Enter starts a second line; plain Enter adds lines only once there are some.
          if (!event.nativeEvent.isComposing) {
            event.preventDefault();
            el.blur();
          }
          return;
        }
        if (event.key === "ArrowDown" && el.value.indexOf("\n", el.selectionEnd) !== -1) {
          event.stopPropagation();
          return;
        }
        onKeyDown(event);
      }}
      className={cn(ROW_INPUT_CLASS, "block resize-none overflow-hidden")}
    />
  );
}

function PropertyNumberInput({
  fieldKey,
  value,
  editable,
  held,
  inputRef,
  onCommit,
}: {
  fieldKey: string;
  value: number;
  editable: boolean;
  held: boolean;
  inputRef?: (el: HTMLInputElement | null) => void;
  onCommit: (next: JsonValue) => boolean;
}) {
  const formatted = String(value);
  const [draft, setDraft] = useState(formatted);
  const [prevFormatted, setPrevFormatted] = useState(formatted);
  const [invalid, setInvalid] = useState(false);

  if (prevFormatted !== formatted) {
    setPrevFormatted(formatted);
    setDraft(formatted);
    if (invalid) setInvalid(false);
  }

  const commit = (): boolean => {
    if (!editable || held) {
      setDraft(formatted);
      setInvalid(false);
      return true;
    }
    if (draft === formatted) {
      setInvalid(false);
      return true;
    }
    if (draft.trim() === "") {
      setInvalid(false);
      return onCommit("");
    }
    const parsed = parseNumberInput(draft);
    if (parsed === null) {
      setInvalid(true);
      return false;
    }
    if (Object.is(parsed, value)) {
      setDraft(formatted);
      setInvalid(false);
      return true;
    }
    const ok = onCommit(parsed);
    setInvalid(false);
    if (!ok) setDraft(formatted);
    return true;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (commit()) event.currentTarget.blur();
      return;
    }
    if (event.key === "Escape" && draft !== formatted) {
      event.preventDefault();
      setDraft(formatted);
      setInvalid(false);
      return;
    }
    if (draft !== formatted && isEditorUndoKey(event)) {
      event.stopPropagation();
    }
  };

  return (
    <input
      ref={inputRef}
      type="text"
      inputMode="decimal"
      value={draft}
      aria-label={t`Value of ${fieldKey}`}
      aria-invalid={invalid || undefined}
      readOnly={held}
      disabled={!editable}
      onChange={(event) => {
        setDraft(event.target.value);
        if (invalid) setInvalid(false);
      }}
      onBlur={commit}
      onKeyDown={handleKeyDown}
      className={cn(ROW_INPUT_CLASS, "tabular-nums")}
    />
  );
}

function PropertyDateInput({
  withTime,
  fieldKey,
  value,
  editable,
  held,
  inputRef,
  onCommit,
}: {
  withTime: boolean;
  fieldKey: string;
  value: string;
  editable: boolean;
  held: boolean;
  inputRef?: (el: HTMLInputElement | null) => void;
  onCommit: (next: JsonValue) => boolean;
}) {
  return (
    <input
      ref={inputRef}
      type={withTime ? "datetime-local" : "date"}
      value={value}
      aria-label={t`Value of ${fieldKey}`}
      readOnly={held}
      disabled={!editable}
      onChange={(event) => {
        if (!editable || held) return;
        onCommit(event.target.value);
      }}
      className={cn(ROW_INPUT_CLASS, "w-auto max-w-full tabular-nums")}
    />
  );
}
