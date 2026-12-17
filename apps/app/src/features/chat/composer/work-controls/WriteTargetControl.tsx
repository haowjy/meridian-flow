import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { DraftId } from "@meridian/contracts";
import { type WorkDraft, workDraftName } from "@meridian/contracts/drafts";
import type { Work } from "@meridian/contracts/works";
import { Zap } from "lucide-react";
import { useRef } from "react";
import { useWorkDrafts } from "@/client/query/draft-commands";
import { handleListKeys } from "@/components/ui/list-keys";
import { PickerRow, PickerSeparator } from "@/components/ui/picker";
import { DraftVersionLabel, NewDraftLabel } from "@/features/draft-review/DraftSwitcher";
import { workDraftVersions } from "@/features/draft-review/work-draft-menu";
import { ComposerCurrentValueTrigger, type ComposerToolbarControl } from "../toolbar";

/** The Work's drafts a chat can write into, offered beside Auto-apply. */
export type WriteTargetDrafts = {
  list: readonly WorkDraft[];
  currentId: DraftId | null;
  onPick(draftId: DraftId | null): void;
  onNew(): void;
};

export function useComposerDrafts(input: {
  projectId: string;
  work: Work | null;
  currentId: DraftId | null;
  onPick(draftId: DraftId | null): void;
  onNew?: (drafts: readonly WorkDraft[]) => void;
}): WriteTargetDrafts | null {
  const workId = input.work && !input.work.isNoWork ? input.work.id : null;
  const workDrafts = useWorkDrafts(input.projectId, workId);
  const list = workDrafts.drafts;
  if (!workId || !list) return null;
  return {
    list,
    currentId: input.currentId,
    onPick: input.onPick,
    onNew: () => {
      if (input.onNew) {
        input.onNew(list);
        return;
      }
      const id = workDrafts.create();
      if (id) input.onPick(id);
    },
  };
}

export function useWriteTargetToolbarControl({
  draftId,
  onChoose,
  drafts,
  takesEffectNextReply = false,
  runningTurnDraftId,
}: {
  draftId: DraftId | null;
  onChoose(draftId: DraftId | null): void;
  drafts?: WriteTargetDrafts | null;
  takesEffectNextReply?: boolean;
  runningTurnDraftId?: DraftId | null;
}): ComposerToolbarControl {
  const directRef = useRef<HTMLButtonElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const list = drafts?.list ?? [];
  const current = draftId ? list.find((draft) => draft.id === draftId) : null;
  const localizedValue =
    draftId === null ? t`Auto-apply` : current ? workDraftName(current) : t`New draft`;
  const label = t`AI writes to: ${localizedValue}`;
  const thisReplyNote = takesEffectNextReply ? t`This reply` : undefined;
  const rows = drafts
    ? workDraftVersions(
        list,
        (id) => draftId !== null && id === draftId,
        (id) => {
          if (id !== draftId) onChoose(id as DraftId);
        },
      )
    : [];
  return {
    id: "write-target",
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
        repairRevision: [draftId ?? "auto", ...list.map((draft) => draft.id)].join(),
        candidates: [
          { key: `selected:${draftId ?? "auto"}`, ref: selectedRef },
          { key: "first:direct", ref: directRef },
        ],
        fallback: "content",
      },
      render: ({ terminalClose }) => (
        <fieldset className="m-0 min-w-0 border-0 p-0" onKeyDown={handleListKeys}>
          <div role="radiogroup" aria-label={t`AI writes to`}>
            <PickerRow
              ref={draftId === null ? selectedRef : directRef}
              checked={draftId === null}
              note={thisReplyNote && runningTurnDraftId === null ? thisReplyNote : undefined}
              onSelect={() => {
                if (draftId !== null) onChoose(null);
                terminalClose();
              }}
            >
              <Zap aria-hidden />
              <Trans>Auto-apply</Trans>
            </PickerRow>
            {rows.length > 0 ? <PickerSeparator /> : null}
            {rows.map((row) => (
              <PickerRow
                key={row.key}
                ref={row.current ? selectedRef : undefined}
                checked={row.current}
                note={thisReplyNote && runningTurnDraftId === row.key ? thisReplyNote : row.note}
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
