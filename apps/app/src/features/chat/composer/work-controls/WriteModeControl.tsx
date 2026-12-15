import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AiWriteMode } from "@meridian/contracts/works";
import { useRef } from "react";
import { handleListKeys } from "@/components/ui/list-keys";
import { PickerRow } from "@/components/ui/picker";
import { ComposerCurrentValueTrigger, type ComposerToolbarControl } from "../toolbar";

export function useWriteModeToolbarControl({
  value,
  onChoose,
}: {
  value: AiWriteMode;
  onChoose(mode: AiWriteMode): void;
}): ComposerToolbarControl {
  const draftRef = useRef<HTMLButtonElement | null>(null);
  const directRef = useRef<HTMLButtonElement | null>(null);
  const localizedValue = value === "draft" ? t`Draft` : t`Auto-apply`;
  return {
    id: "write-mode",
    priority: 400,
    item: {
      ariaLabel: t`AI write mode: ${localizedValue}`,
      label: <Trans>Write mode</Trans>,
      value: localizedValue,
    },
    inline: ({ trigger }) => (
      <ComposerCurrentValueTrigger
        binding={trigger}
        ariaLabel={t`AI write mode: ${localizedValue}`}
      >
        {localizedValue}
      </ComposerCurrentValueTrigger>
    ),
    panel: {
      ariaLabel: t`AI write mode`,
      size: "compact",
      focus: {
        pageId: "choices",
        repairRevision: value,
        candidates: [
          { key: `selected:${value}`, ref: value === "draft" ? draftRef : directRef },
          { key: "first:draft", ref: draftRef },
        ],
        fallback: "content",
      },
      render: ({ terminalClose }) => (
        <div
          role="radiogroup"
          aria-label={t`AI write mode`}
          className="space-y-[var(--chat-space-inline)]"
          onKeyDown={handleListKeys}
        >
          {(["draft", "direct"] as const).map((mode) => (
            <PickerRow
              key={mode}
              ref={mode === "draft" ? draftRef : directRef}
              checked={value === mode}
              onSelect={() => {
                if (mode !== value) onChoose(mode);
                terminalClose();
              }}
            >
              {mode === "draft" ? <Trans>Draft</Trans> : <Trans>Auto-apply</Trans>}
            </PickerRow>
          ))}
        </div>
      ),
    },
  };
}
