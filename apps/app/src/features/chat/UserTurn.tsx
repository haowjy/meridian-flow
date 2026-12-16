import { t } from "@lingui/core/macro";
import type { Turn } from "@meridian/contracts/protocol";
import type { BranchControls, WriterFoldedOccurrence, WriterText } from "@meridian/thread-client";
import { ChevronRight, Loader2, Pencil, X } from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import type { UserTurnRecovery } from "@/client/chat-submissions/presentation";
import { useTopChatId } from "@/client/query/useTopChat";
import { CopyIconButton } from "@/components/app/CopyTextButton";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import {
  useOpenInEditor,
  useProjectDocumentNavigationProjectId,
} from "@/features/project/context/open-project-document";
import { cn } from "@/lib/utils";
import { Markdown } from "@/rich-content/Markdown";
import { assistantTurnCopyHtml } from "./assistant-turn-copy";
import { SentAttachmentTray } from "./attachments";
import { AnchoredCards } from "./ChatCards";
import { HandoffTurnAction, useTurnDerivation } from "./derivation/DeriveTurnActions";
import type { TurnQueueControls } from "./TurnList";
import { TURN_ACTION_TOOLTIP_SIDE } from "./turn-action-tooltip";
import { VersionSwitcher } from "./VersionSwitcher";

export type UserTurnProps = {
  threadId: string;
  turn: Turn;
  writer: WriterText;
  queued?: boolean;
  queueControls?: TurnQueueControls | null;
  lastQueued?: boolean;
  queuedCount?: number;
  submissionRecovery?: UserTurnRecovery | null;
  onEdit?: ((turnId: string) => void) | null;
  inlineEditor?: ReactNode;
  dimmedForEdit?: boolean;
  branchControls?: BranchControls | null;
  switchingBranch?: boolean;
  onSwitchBranch?: ((targetTurnId: string) => void) | null;
};

export const UserTurn = memo(function UserTurn({
  threadId,
  turn,
  writer: projected,
  submissionRecovery = null,
  queued = false,
  queueControls = null,
  lastQueued = false,
  queuedCount = 0,
  onEdit = null,
  inlineEditor = null,
  dimmedForEdit = false,
  branchControls = null,
  switchingBranch = false,
  onSwitchBranch = null,
}: UserTurnProps) {
  const handoff = useTurnDerivation() !== null && !queued && turn.status === "complete";
  const projectId = useProjectDocumentNavigationProjectId();
  const openDocument = useOpenInEditor(projectId ?? undefined);
  const topChatId = useTopChatId(projectId, threadId, projected.references.length > 0);

  const openRef = (documentId: string, options?: { background?: boolean; uri?: string }) => {
    const uri =
      options?.uri ??
      projected.references.find((ref) => ref.kind === "document" && ref.documentId === documentId)
        ?.uri;
    void openDocument({
      documentId,
      ...(options?.background ? { background: true as const } : {}),
      ...(uri ? { uri, chatId: topChatId ?? undefined } : {}),
    });
  };

  if (inlineEditor) {
    return (
      <article
        className="w-full"
        data-attachment-scope=""
        data-turn-id={turn.id}
        data-turn-role="user"
        aria-label={t`Edit your message`}
        data-editing=""
      >
        {inlineEditor}
      </article>
    );
  }

  const queuedRow = queued && turn.status !== "pending" && turn.status !== "error";
  const hasVisibleText = projected.text.trim().length > 0;
  const content = (
    <>
      {hasVisibleText ? (
        <Markdown
          breaks
          references={projected.references}
          skills={projected.skills}
          onOpenReference={openRef}
        >
          {projected.text}
        </Markdown>
      ) : null}
      {projected.folded.length > 0 ? (
        <div className={cn("flex flex-col gap-1.5", hasVisibleText && "mt-2")}>
          {projected.folded.map((item, index) => (
            <FoldedBlockDisclosure key={`${index}:${item.summary}`} item={item} />
          ))}
        </div>
      ) : null}
    </>
  );

  const canCopy = Boolean(projected.text.trim() && !queuedRow && turn.status === "complete");
  const hasFooter = Boolean(
    !dimmedForEdit && (canCopy || handoff || onEdit || (branchControls && onSwitchBranch)),
  );

  return (
    <article
      className={
        dimmedForEdit ? "user-turn pointer-events-none select-none opacity-40" : "user-turn"
      }
      data-attachment-scope=""
      data-turn-id={turn.id}
      data-turn-role="user"
      aria-label={queuedRow ? t`Your message, queued` : t`Your message`}
      data-queued={queuedRow ? "" : undefined}
      data-editing-batch-member={dimmedForEdit ? "" : undefined}
    >
      <SentAttachmentTray
        projectId={projectId}
        references={projected.references}
        onOpen={(item) => openRef(item.documentId, { uri: item.uri })}
      />
      {queuedRow && queueControls ? (
        <div className="flex items-center justify-end gap-[var(--chat-space-inline)]">
          <div className="user-message-bubble min-w-0">{content}</div>
          <IconButton
            type="button"
            data-queue-control="move-to-box"
            label={t`Move to the message box`}
            className="shrink-0"
            onClick={() => queueControls.remove(turn.id)}
          >
            <X aria-hidden />
          </IconButton>
        </div>
      ) : (
        <div className="user-message-bubble">{content}</div>
      )}
      {turn.status === "pending" ? (
        <p
          data-user-turn-status={submissionRecovery?.waiting ? "stalled" : "pending"}
          role="status"
          className="mt-[var(--chat-space-inline)] flex items-center justify-end gap-[var(--chat-space-inline)] text-xs text-muted-foreground"
        >
          {submissionRecovery?.waiting ? (
            t`Waiting to send`
          ) : (
            <>
              <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden />
              {t`Sending`}
            </>
          )}
        </p>
      ) : null}
      {queuedRow &&
      queueControls &&
      lastQueued &&
      (queuedCount >= 2 || queueControls.sendNow.available) ? (
        <div className="mt-[var(--chat-space-inline)] flex flex-wrap items-center justify-end gap-x-[var(--chat-space-block)] text-xs text-muted-foreground">
          {queuedCount >= 2 ? (
            <Button
              type="button"
              variant="quiet"
              size="meta"
              data-queue-control="cancel-queue"
              onClick={queueControls.cancelQueue}
            >
              {t`Cancel queue`}
            </Button>
          ) : null}
          {queueControls.sendNow.available ? (
            <Button
              type="button"
              variant="quiet"
              size="meta"
              data-queue-control="send-now"
              data-busy={queueControls.sendNow.busy ? "" : undefined}
              disabled={queueControls.sendNow.busy}
              aria-busy={queueControls.sendNow.busy || undefined}
              aria-label={t`Stop the reply and send now`}
              onClick={queueControls.sendNow.send}
            >
              <span className="inline-grid place-items-center">
                <span
                  className={cn(
                    "col-start-1 row-start-1",
                    queueControls.sendNow.busy && "invisible",
                  )}
                >
                  {t`Send now`}
                </span>
                {queueControls.sendNow.busy ? (
                  <Loader2
                    className="col-start-1 row-start-1 size-3 motion-safe:animate-spin"
                    aria-hidden
                  />
                ) : null}
              </span>
            </Button>
          ) : null}
        </div>
      ) : null}
      {turn.status === "error" && submissionRecovery?.moving ? (
        <p
          data-user-turn-status="error"
          role="status"
          className="mt-[var(--chat-space-inline)] text-right text-xs text-muted-foreground"
        >
          {t`Moved to the message box.`}
        </p>
      ) : null}
      {turn.status === "error" && !submissionRecovery?.moving ? (
        <AnchoredCards
          anchor={{ message: turn.id }}
          recovery={submissionRecovery}
          wrapClassName="mt-[var(--chat-space-block)] flex w-0 min-w-full justify-end"
        />
      ) : null}
      {hasFooter ? (
        <div
          className="mt-[var(--chat-space-inline)] flex min-h-6 items-center justify-end gap-[var(--chat-space-inline)]"
          data-user-turn-actions
        >
          {canCopy || handoff || onEdit ? (
            <div className="user-turn-actions flex items-center gap-[var(--chat-space-inline)] transition-opacity">
              {canCopy ? (
                <CopyIconButton
                  text={projected.text}
                  html={() => assistantTurnCopyHtml(projected.text)}
                  tooltipSide={TURN_ACTION_TOOLTIP_SIDE}
                />
              ) : null}
              {onEdit ? (
                <IconButton
                  type="button"
                  label={t`Edit message`}
                  tooltipSide={TURN_ACTION_TOOLTIP_SIDE}
                  data-user-turn-action="edit"
                  onClick={() => onEdit(turn.id)}
                >
                  <Pencil aria-hidden />
                </IconButton>
              ) : null}
              {handoff ? <HandoffTurnAction turnId={turn.id} /> : null}
            </div>
          ) : null}
          {branchControls && onSwitchBranch ? (
            <VersionSwitcher
              controls={branchControls}
              switching={switchingBranch}
              onSwitch={onSwitchBranch}
            />
          ) : null}
        </div>
      ) : null}
    </article>
  );
});
UserTurn.displayName = "UserTurn";

function FoldedBlockDisclosure({ item }: { item: WriterFoldedOccurrence }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div
      data-folded-block=""
      data-expanded={expanded ? "" : undefined}
      className="overflow-hidden rounded-md border border-border-subtle bg-card/70"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="focus-ring flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-ink-fill"
      >
        <span className="truncate">{item.summary}</span>
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            expanded && "rotate-90",
          )}
          aria-hidden
        />
      </button>
      {expanded ? (
        <div
          data-folded-block-body=""
          className="max-h-64 overflow-y-auto overscroll-contain border-t border-border-subtle px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground"
        >
          {item.text}
        </div>
      ) : null}
    </div>
  );
}
