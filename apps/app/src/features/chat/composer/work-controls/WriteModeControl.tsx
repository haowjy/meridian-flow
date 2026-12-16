import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type WorkDraft, workDraftName } from "@meridian/contracts/drafts";
import type { AiWriteMode, Work } from "@meridian/contracts/works";
import { Zap } from "lucide-react";
import { useRef } from "react";
import { useWorkDrafts } from "@/client/query/draft-commands";
import { handleListKeys } from "@/components/ui/list-keys";
import { PickerRow, PickerSeparator } from "@/components/ui/picker";
import { DraftVersionLabel, NewDraftLabel } from "@/features/draft-review/DraftSwitcher";
import { workDraftVersions } from "@/features/draft-review/work-draft-menu";
import { ComposerCurrentValueTrigger, type ComposerToolbarControl } from "../toolbar";

/** The Work's drafts a chat can write into, offered beside Auto-apply. */
export type WriteModeDrafts = {
  list: readonly WorkDraft[];
  currentId: string | null;
  onPick(draftId: string): void;
  onNew(): void;
};

export function useComposerDrafts(input: {
  projectId: string;
  work: Work | null;
  currentId: string | null;
  onPick(draftId: string): void;
}): WriteModeDrafts | null {
  const workId = input.work && !input.work.isNoWork ? input.work.id : null;
  const workDrafts = useWorkDrafts(input.projectId, workId);
  const list = workDrafts.drafts;
  if (!workId || !list) return null;
  return {
    list,
    currentId: input.currentId,
    onPick: input.onPick,
    onNew: () => {
      const id = workDrafts.create();
      if (id) input.onPick(id);
    },
  };
}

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
    : [];
  return {
    id: "write-mode",
    priority: 400,
    item: {
      ariaLabel: label,
      label: <Trans>AI writes to</Trans>,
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
        <fieldset className="m-0 min-w-0 border-0 p-0" onKeyDown={handleListKeys}>
          <div role="radiogroup" aria-label={t`AI writes to`}>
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
                <DraftVersionLabel draft={row} />
              </PickerRow>
            ))}
          </div>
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
                <NewDraftLabel />
              </PickerRow>
            </>
          ) : null}
        </fieldset>
      ),
    },
  };
}
