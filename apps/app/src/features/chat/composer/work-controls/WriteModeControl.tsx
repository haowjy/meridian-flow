import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type WorkDraft, workDraftName } from "@meridian/contracts/drafts";
import type { AiWriteMode } from "@meridian/contracts/works";
import { FilePen, Plus, Zap } from "lucide-react";
import { useRef } from "react";
import { handleListKeys } from "@/components/ui/list-keys";
import { PickerRow, PickerSeparator } from "@/components/ui/picker";
import { workDraftVersions } from "@/features/draft-review/work-draft-menu";
import { ComposerCurrentValueTrigger, type ComposerToolbarControl } from "../toolbar";

/** The Work's drafts a chat can write into, offered beside Auto-apply. */
export type WriteModeDrafts = {
  list: readonly WorkDraft[];
  currentId: string | null;
  onPick(draftId: string): void;
  onNew(): void;
};

export function useWriteModeToolbarControl({
  value,
  onChoose,
  drafts,
}: {
  value: AiWriteMode;
  onChoose(mode: AiWriteMode): void;
  drafts?: WriteModeDrafts | null;
}): ComposerToolbarControl {
  const directRef = useRef<HTMLButtonElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const list = drafts?.list ?? [];
  const current = list.find((draft) => draft.id === drafts?.currentId);
  const localizedValue =
    value === "direct"
      ? t`Auto-apply`
      : list.length > 1 && current
        ? workDraftName(current)
        : t`Draft`;
  const label = t`AI writes to: ${localizedValue}`;
  const toDraft = () => {
    if (value !== "draft") onChoose("draft");
  };
  const rows = drafts
    ? workDraftVersions(
        list,
        (id) => value === "draft" && id === drafts.currentId,
        (id) => {
          toDraft();
          if (id !== drafts.currentId) drafts.onPick(id);
        },
      )
    : [
        {
          key: "draft",
          name: t`Draft`,
          note: undefined,
          current: value === "draft",
          onSelect: toDraft,
        },
      ];
  return {
    id: "write-mode",
    priority: 400,
    item: {
      ariaLabel: label,
      label: <Trans>Write mode</Trans>,
      value: localizedValue,
    },
    inline: ({ trigger }) => (
      <ComposerCurrentValueTrigger binding={trigger} ariaLabel={label}>
        {localizedValue}
      </ComposerCurrentValueTrigger>
    ),
    panel: {
      ariaLabel: t`AI writes to`,
      size: "compact",
      focus: {
        pageId: "choices",
        repairRevision: [value, drafts?.currentId, ...list.map((draft) => draft.id)].join(),
        candidates: [
          { key: `selected:${value}:${drafts?.currentId}`, ref: selectedRef },
          { key: "first:direct", ref: directRef },
        ],
        fallback: "content",
      },
      render: ({ terminalClose }) => (
        <div role="radiogroup" aria-label={t`AI writes to`} onKeyDown={handleListKeys}>
          <PickerRow
            ref={value === "direct" ? selectedRef : directRef}
            checked={value === "direct"}
            onSelect={() => {
              if (value !== "direct") onChoose("direct");
              terminalClose();
            }}
          >
            <Zap aria-hidden />
            <Trans>Auto-apply</Trans>
          </PickerRow>
          {drafts ? <PickerSeparator /> : null}
          {rows.map((row) => (
            <PickerRow
              key={row.key}
              ref={row.current ? selectedRef : undefined}
              checked={row.current}
              note={row.note}
              onSelect={() => {
                row.onSelect();
                terminalClose();
              }}
            >
              <FilePen aria-hidden />
              <span className="min-w-0 flex-1 truncate text-left">{row.name}</span>
            </PickerRow>
          ))}
          {drafts ? (
            <>
              <PickerSeparator />
              <PickerRow
                onSelect={() => {
                  toDraft();
                  drafts.onNew();
                  terminalClose();
                }}
              >
                <Plus aria-hidden />
                <Trans>New draft</Trans>
              </PickerRow>
            </>
          ) : null}
        </div>
      ),
    },
  };
}
