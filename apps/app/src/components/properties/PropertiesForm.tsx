import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SpaceProperties } from "@meridian/contracts";
import type { JsonValue } from "@meridian/contracts/threads";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import type { Editor } from "@tiptap/core";
import {
  type FocusEvent,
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
import { Chip } from "@/components/ui/chip";
import {
  convertPropertyValue,
  defaultValueForNewProperty,
  inferPropertyKind,
  isPrimitiveList,
  type PickableKind,
  valueFromFirstText,
} from "@/core/properties/property-kind";
import { handleEditorUndoKeyDown, isEditorUndoKey } from "@/core/properties/use-synced-text-field";
import { type PropertyChange, propertyAsYaml } from "@/core/properties/yaml-write";
import { i18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AddPropertyMenu, type AddPropertyOption } from "./AddPropertyMenu";
import {
  type CloseField,
  InlineNumberField,
  InlineTextField,
  isStayingInFieldRow,
  PROPERTY_DIRECT_INPUT_CLASS,
} from "./InlinePropertyInputs";
import { PROPERTY_KIND_ICONS, PropertyKindIcon, propertyIcon } from "./PropertyKindIcon";
import { PropertyListField } from "./PropertyListField";
import { PropertyMenu } from "./PropertyMenu";
import { PropertyCheckbox, PropertyRow as SharedPropertyRow } from "./PropertyRow";
import { PropertySuggestionInput } from "./PropertySuggestionPopover";
import { PROPERTY_FIELD_CLASS, PROPERTY_LABEL_CLASS } from "./property-field";

export type PropertyEntry = readonly [key: string, value: JsonValue];

export type PropertiesWrite = (
  build: (latest: readonly PropertyEntry[]) => readonly PropertyChange[],
  options?: { discrete?: boolean },
) => boolean;

export type PropertiesFormHandle = {
  focusFirst: () => void;
  startAdd: () => void;
};

const KEY_INPUT_CLASS = cn(
  PROPERTY_FIELD_CLASS,
  PROPERTY_LABEL_CLASS,
  "min-h-6 w-full truncate py-[3px] hover:text-foreground focus:text-foreground max-md:min-h-9",
);

const PICKABLE_KINDS: readonly PickableKind[] = [
  "text",
  "list",
  "number",
  "boolean",
  "date",
  "datetime",
];

function kindLabel(kind: PickableKind): string {
  switch (kind) {
    case "text":
      return t`Text`;
    case "list":
      return t`List`;
    case "number":
      return t`Number`;
    case "boolean":
      return t`Checkbox`;
    case "date":
      return t`Date`;
    case "datetime":
      return t`Date & time`;
  }
}

function formatIsoDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Intl.DateTimeFormat(i18n.locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatIsoDateTime(value: string): string {
  const [datePart, timePart] = value.split("T");
  if (!datePart || !timePart) return value;
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute, second = 0] = timePart.split(":").map(Number);
  if (!year || !month || !day) return value;
  return new Intl.DateTimeFormat(i18n.locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day, hour, minute, second)));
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
  write,
}: {
  editor: Editor;
  entries: readonly PropertyEntry[];
  editable: boolean;
  held?: boolean;
  allowRename?: boolean;
  suggestions?: SpaceProperties;
  reservedKeys?: ReadonlySet<string>;
  addLabel?: string;
  formRef?: Ref<PropertiesFormHandle>;
  onCancelEmptyAdd?: () => void;
  onRemoveLast?: () => void;
  onExitDown?: () => void;
  onExitEscape?: () => void;
  write: PropertiesWrite;
}) {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [selectedKind, setSelectedKind] = useState<PickableKind | null>(null);
  const [openFieldKey, setOpenFieldKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLFieldSetElement | null>(null);
  const justAddedRef = useRef(false);
  const pointerDownTargetRowRef = useRef<string | null>(null);
  const firstFocusElRef = useRef<HTMLElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const valueRefs = useRef(new Map<string, HTMLElement>());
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

  useEffect(() => {
    const clearTarget = () => {
      pointerDownTargetRowRef.current = null;
    };
    window.addEventListener("pointerup", clearTarget);
    window.addEventListener("pointercancel", clearTarget);
    return () => {
      window.removeEventListener("pointerup", clearTarget);
      window.removeEventListener("pointercancel", clearTarget);
    };
  }, []);

  // Close the open property row when clicking outside it (ignoring portalled menus/dialogs).
  useEffect(() => {
    if (!openFieldKey) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(
          "[data-radix-popper-content-wrapper], [role='dialog'], [role='menu'], [role='listbox']",
        )
      ) {
        return;
      }
      const openRow = containerRef.current?.querySelector(
        `[data-property-row="${CSS.escape(openFieldKey)}"]`,
      );
      if (openRow?.contains(target)) return;
      const otherRow = target.closest("[data-property-row]");
      if (otherRow && containerRef.current?.contains(otherRow)) return;
      if (
        document.activeElement instanceof HTMLElement &&
        openRow?.contains(document.activeElement)
      ) {
        document.activeElement.blur();
      }
      setOpenFieldKey(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [openFieldKey]);

  const closeField = useCallback((key: string, options?: { restoreFocus?: boolean }) => {
    if (
      !options?.restoreFocus &&
      pointerDownTargetRowRef.current &&
      pointerDownTargetRowRef.current !== key
    ) {
      return;
    }
    setOpenFieldKey((current) => (current === key ? null : current));
    if (options?.restoreFocus) {
      requestAnimationFrame(() => {
        valueRefs.current.get(key)?.focus();
      });
    }
  }, []);

  const startAdd = useCallback(() => {
    if (!editable || held) return;
    setSelectedKind(null);
    setAddMenuOpen(true);
  }, [editable, held]);

  const focusFirst = useCallback(() => {
    firstFocusElRef.current?.focus();
  }, []);

  useImperativeHandle(formRef, () => ({ focusFirst, startAdd }), [focusFirst, startAdd]);

  const bindFirstFocus = useCallback((el: HTMLElement | null) => {
    firstFocusElRef.current = el;
  }, []);

  const commitNewProperty = (rawName: string, kindOverride?: PickableKind): boolean => {
    if (!editable || held) return false;
    const trimmed = rawName.trim();
    if (!trimmed || existingKeys.has(trimmed)) return false;
    const kind = kindOverride ?? selectedKind;
    const initialValue = kind
      ? convertPropertyValue("", kind)
      : defaultValueForNewProperty(trimmed, listSuggestions);
    const ok = write(() => [{ kind: "set", path: [trimmed], value: initialValue }], {
      discrete: true,
    });
    if (!ok) return false;
    justAddedRef.current = true;
    setSelectedKind(null);
    if (inferPropertyKind(initialValue) !== "boolean") {
      setOpenFieldKey(trimmed);
    }
    return true;
  };

  const handleAddMenuOpenChange = (nextOpen: boolean) => {
    setAddMenuOpen(nextOpen);
    if (!nextOpen) {
      setSelectedKind(null);
      if (justAddedRef.current) {
        justAddedRef.current = false;
        return;
      }
      if (entries.length === 0) {
        onCancelEmptyAdd?.();
      }
    }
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
    if (event.key === "Escape") {
      if (openFieldKey) {
        event.preventDefault();
        closeField(openFieldKey, { restoreFocus: true });
        return;
      }
      if (onExitEscape) {
        event.preventDefault();
        onExitEscape();
        return;
      }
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

  const suggestionOptions: AddPropertyOption[] = useMemo(() => {
    const keys = suggestions?.keys ?? [];
    return keys
      .filter((key) => !existingKeys.has(key))
      .map((key) => {
        const inferredKind = inferPropertyKind(defaultValueForNewProperty(key, listSuggestions));
        return {
          id: key,
          label: key,
          searchText: key,
          icon: propertyIcon(inferredKind, key),
          onSelect: () => {
            commitNewProperty(key);
          },
        };
      });
  }, [existingKeys, listSuggestions, suggestions?.keys]);

  const kindOptions: AddPropertyOption[] = PICKABLE_KINDS.map((kind) => ({
    id: `kind:${kind}`,
    label: kindLabel(kind),
    icon: PROPERTY_KIND_ICONS[kind],
    active: selectedKind === kind,
    onSelect: (query) => {
      if (query) {
        commitNewProperty(query, kind);
      } else {
        setSelectedKind((current) => (current === kind ? null : kind));
      }
    },
  }));

  return (
    <fieldset
      ref={containerRef}
      className="@container/properties m-0 flex min-w-0 flex-col gap-0.5 border-0 p-0"
      onKeyDown={handleFormKeyDown}
      onPointerDownCapture={(event) => {
        pointerDownTargetRowRef.current =
          event.target instanceof HTMLElement
            ? (event.target.closest<HTMLElement>("[data-property-row]")?.dataset.propertyRow ??
              null)
            : null;
      }}
    >
      {entries.map(([key, value], index) => {
        const isFirst = index === 0;
        const isLast = index === entries.length - 1;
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
            open={editable && openFieldKey === key}
            onToggle={() => setOpenFieldKey((current) => (current === key ? null : key))}
            onClose={(opts) => closeField(key, opts)}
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
              if (openFieldKey === key) setOpenFieldKey(null);
              const neighbor = (entries[index + 1] ?? entries[index - 1])?.[0];
              requestAnimationFrame(() => {
                const target = neighbor ? valueRefs.current.get(neighbor) : undefined;
                (target ?? addButtonRef.current)?.focus();
              });
            }}
            onPaste={pasteProperties}
            write={write}
          />
        );
      })}

      <AddPropertyMenu
        primaryOptions={suggestionOptions}
        secondarySectionLabel={<Trans>Type</Trans>}
        secondaryOptions={kindOptions}
        filterSecondary={false}
        leadingIcon={selectedKind ? PROPERTY_KIND_ICONS[selectedKind] : PROPERTY_KIND_ICONS.text}
        addLabel={addLabel}
        editable={editable}
        held={held}
        open={addMenuOpen}
        onOpenChange={handleAddMenuOpenChange}
        triggerRef={(el) => {
          addButtonRef.current = el;
          if (entries.length === 0) bindFirstFocus(el);
        }}
        dataExitDown
        canAddCustomKey={(key) => !existingKeys.has(key)}
        onAddCustomKey={(key) => commitNewProperty(key)}
      />
    </fieldset>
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
  open,
  onToggle,
  onClose,
  isLast,
  firstFocusRef,
  bindValueRef,
  onRemove,
  onPaste,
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
  open: boolean;
  onToggle: () => void;
  onClose: CloseField;
  isLast: boolean;
  firstFocusRef?: (el: HTMLElement | null) => void;
  bindValueRef: (el: HTMLElement | null) => void;
  onRemove: () => void;
  onPaste: () => void;
  write: PropertiesWrite;
}) {
  const kind = inferPropertyKind(value);
  const [duplicateRename, setDuplicateRename] = useState(false);
  const duplicateId = useId();

  const commitValue = (nextValue: JsonValue): boolean => {
    if (held || !editable) return false;
    return write(() => [{ kind: "set", path: [fieldKey], value: nextValue }], {
      discrete: true,
    });
  };

  const commitRename = (nextKey: string): boolean => {
    if (held || !editable || !allowRename) return false;
    return write(() => [{ kind: "rename", from: fieldKey, to: nextKey }], {
      discrete: true,
    });
  };

  const copy = () => navigator.clipboard.writeText(propertyAsYaml(fieldKey, value));

  const labelSlot = (
    <>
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
      ) : (
        <span className={cn(PROPERTY_LABEL_CLASS, "min-w-0 truncate px-1")}>{fieldKey}</span>
      )}
    </>
  );

  const duplicateFooter = duplicateRename ? (
    <p id={duplicateId} role="status" className="mt-0.5 pl-6 text-xs leading-4 text-warning-ink">
      <Trans>Already used</Trans>
    </p>
  ) : null;

  const removeProps = editable
    ? {
        onRemove,
        removeLabel: t`Remove ${fieldKey}`,
        removeDisabled: held,
      }
    : {};

  if (kind === "boolean" && typeof value === "boolean") {
    return (
      <SharedPropertyRow
        fieldId={fieldKey}
        labelSlot={labelSlot}
        interactive={editable}
        footer={duplicateFooter}
        dataExitDown={isLast}
        {...removeProps}
      >
        <div className="flex items-center px-2">
          <PropertyCheckbox
            inputRef={bindValueRef}
            ariaLabel={t`Value of ${fieldKey}`}
            checked={value}
            disabled={!editable}
            readOnly={held}
            onCheckedChange={(checked) => commitValue(checked)}
          />
        </div>
      </SharedPropertyRow>
    );
  }

  if (kind === "complex") {
    return (
      <SharedPropertyRow
        fieldId={fieldKey}
        labelSlot={labelSlot}
        interactive={false}
        footer={duplicateFooter}
        dataExitDown={isLast}
        {...removeProps}
      >
        <span className="truncate px-2 text-xs text-muted-foreground">
          <Trans>An Agent can change this</Trans>
        </span>
      </SharedPropertyRow>
    );
  }

  if (kind === "list" && isPrimitiveList(value)) {
    const isTags = fieldKey === "tags";
    const summaryNode =
      value.length > 0 ? (
        <span className="flex flex-wrap items-center gap-1">
          {value.map((item, idx) => (
            <Chip
              key={`${String(item)}-${idx}`}
              kind="label"
              tone={isTags ? "jade" : "neutral"}
              className="max-w-full py-0 font-normal"
            >
              <span className="truncate">{String(item)}</span>
            </Chip>
          ))}
        </span>
      ) : (
        t`Empty`
      );

    return (
      <SharedPropertyRow
        fieldId={fieldKey}
        labelSlot={labelSlot}
        summary={summaryNode}
        mutedSummary={value.length === 0}
        open={open}
        interactive={editable}
        onToggle={() => {
          if (editable) onToggle();
        }}
        valueAriaLabel={t`Value of ${fieldKey}`}
        valueButtonRef={bindValueRef}
        footer={duplicateFooter}
        dataExitDown={isLast}
        {...removeProps}
      >
        <InlineDocumentListField
          editor={editor}
          fieldKey={fieldKey}
          values={value}
          suggestions={listSuggestions}
          editable={editable}
          held={held}
          onCommit={commitValue}
          onClose={onClose}
        />
      </SharedPropertyRow>
    );
  }

  if ((kind === "date" || kind === "datetime") && typeof value === "string") {
    const formatted = kind === "datetime" ? formatIsoDateTime(value) : formatIsoDate(value);
    return (
      <SharedPropertyRow
        fieldId={fieldKey}
        labelSlot={labelSlot}
        interactive={editable}
        footer={duplicateFooter}
        dataExitDown={isLast}
        {...removeProps}
      >
        {editable ? (
          <InlineDateField
            withTime={kind === "datetime"}
            fieldKey={fieldKey}
            value={value}
            autoFocus={open}
            editable={editable}
            held={held}
            inputRef={bindValueRef}
            onCommit={commitValue}
            onClearOpen={() => {
              if (open) onClose({ restoreFocus: false });
            }}
          />
        ) : (
          <span className="px-2 tabular-nums text-foreground">{formatted}</span>
        )}
      </SharedPropertyRow>
    );
  }

  if (kind === "number" && typeof value === "number") {
    return (
      <SharedPropertyRow
        fieldId={fieldKey}
        labelSlot={labelSlot}
        interactive={editable}
        footer={duplicateFooter}
        dataExitDown={isLast}
        {...removeProps}
      >
        <InlineNumberField
          value={value}
          autoFocus={open}
          variant="inline"
          ariaLabel={t`Value of ${fieldKey}`}
          editable={editable}
          held={held}
          allowClear
          inputRef={bindValueRef}
          onCommit={(next) => commitValue(next)}
          onClear={() => commitValue("")}
        />
      </SharedPropertyRow>
    );
  }

  const stringValue = typeof value === "string" ? value : "";
  const startedEmpty = value === null || stringValue === "";
  const isLongText = stringValue.includes("\n") || stringValue.length > 80;

  if (!isLongText) {
    return (
      <SharedPropertyRow
        fieldId={fieldKey}
        labelSlot={labelSlot}
        interactive={editable}
        footer={duplicateFooter}
        dataExitDown={isLast}
        {...removeProps}
      >
        <InlineTextField
          value={stringValue}
          autoFocus={open}
          variant="inline"
          placeholder={t`Empty`}
          ariaLabel={t`Value of ${fieldKey}`}
          editable={editable}
          held={held}
          inputRef={bindValueRef}
          onCommit={(next) => {
            if (value === null && next === "") return true;
            const coerced = startedEmpty ? valueFromFirstText(next) : next;
            return commitValue(coerced);
          }}
        />
      </SharedPropertyRow>
    );
  }

  return (
    <SharedPropertyRow
      fieldId={fieldKey}
      labelSlot={labelSlot}
      summary={stringValue.trim() || t`Empty`}
      mutedSummary={!stringValue.trim()}
      open={open}
      interactive={editable}
      onToggle={() => {
        if (editable) onToggle();
      }}
      valueAriaLabel={t`Value of ${fieldKey}`}
      valueButtonRef={bindValueRef}
      footer={duplicateFooter}
      dataExitDown={isLast}
      {...removeProps}
    >
      <InlineTextField
        value={stringValue}
        multiline
        placeholder={t`Empty`}
        ariaLabel={t`Value of ${fieldKey}`}
        editable={editable}
        held={held}
        onCommit={(next) => {
          if (value === null && next === "") return true;
          const coerced = startedEmpty ? valueFromFirstText(next) : next;
          return commitValue(coerced);
        }}
        onClose={onClose}
      />
    </SharedPropertyRow>
  );
}

function InlineDocumentListField({
  editor,
  fieldKey,
  values,
  suggestions,
  editable,
  held,
  onCommit,
  onClose,
}: {
  editor: Editor;
  fieldKey: string;
  values: readonly (string | number | boolean)[];
  suggestions?: readonly string[];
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
        suggestions={suggestions}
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

function InlineDateField({
  withTime,
  fieldKey,
  value,
  autoFocus = false,
  editable,
  held,
  inputRef: externalRef,
  onCommit,
  onClearOpen,
}: {
  withTime: boolean;
  fieldKey: string;
  value: string;
  autoFocus?: boolean;
  editable: boolean;
  held: boolean;
  inputRef?: (el: HTMLElement | null) => void;
  onCommit: (next: JsonValue) => boolean;
  onClearOpen?: () => void;
}) {
  const initialRef = useRef(value);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!autoFocus) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  return (
    <input
      ref={(el) => {
        inputRef.current = el;
        externalRef?.(el);
      }}
      type={withTime ? "datetime-local" : "date"}
      value={value}
      aria-label={t`Value of ${fieldKey}`}
      readOnly={held}
      disabled={!editable}
      onFocus={() => {
        initialRef.current = value;
      }}
      onChange={(event) => {
        if (!editable || held) return;
        onCommit(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (value !== initialRef.current) onCommit(initialRef.current);
          event.currentTarget.blur();
        } else if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={() => {
        onClearOpen?.();
      }}
      className={cn(PROPERTY_DIRECT_INPUT_CLASS, "w-auto max-w-full tabular-nums")}
    />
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
