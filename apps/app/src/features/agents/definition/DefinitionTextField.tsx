import { useState } from "react";
import {
  type CloseField,
  InlineNumberField,
  InlineTextField,
  isStayingInFieldRow,
  PROPERTY_INLINE_INPUT_CLASS,
} from "@/components/properties/InlinePropertyInputs";
import { UnaddressableRowNotice } from "./DefinitionRow";
import type { WriteField } from "./use-field-write";

export {
  type CloseField,
  InlineNumberField,
  InlineTextField,
  isStayingInFieldRow,
  PROPERTY_INLINE_INPUT_CLASS as DEFINITION_INPUT_BASE,
};

export function DefinitionNameInput({
  value,
  placeholder,
  ariaLabel,
  autoFocus = false,
  editable,
  held,
  write,
}: {
  value: string;
  placeholder: string;
  ariaLabel: string;
  autoFocus?: boolean;
  editable: boolean;
  held: boolean;
  write: WriteField;
}) {
  const [unaddressable, setUnaddressable] = useState(false);

  return (
    <div className="min-w-0 flex-1">
      <InlineTextField
        value={value}
        autoFocus={autoFocus}
        variant="inline"
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        editable={editable}
        held={held}
        spellCheck={false}
        onCommit={(next) =>
          write([{ kind: "set", path: ["name"], value: next }], { discrete: true })
        }
        onUnaddressable={setUnaddressable}
      />
      {unaddressable ? <UnaddressableRowNotice /> : null}
    </div>
  );
}

export function DefinitionDescriptionInput({
  value,
  placeholder,
  ariaLabel,
  editable,
  held,
  write,
  onClose,
}: {
  value: string;
  placeholder: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  write: WriteField;
  onClose: CloseField;
}) {
  const [unaddressable, setUnaddressable] = useState(false);

  return (
    <div>
      <InlineTextField
        value={value}
        multiline
        placeholder={placeholder}
        ariaLabel={ariaLabel}
        editable={editable}
        held={held}
        onCommit={(next) =>
          write([{ kind: "set", path: ["description"], value: next }], { discrete: true })
        }
        onClose={onClose}
        onUnaddressable={setUnaddressable}
      />
      {unaddressable ? <UnaddressableRowNotice /> : null}
    </div>
  );
}
