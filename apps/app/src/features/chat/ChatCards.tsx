import { t } from "@lingui/core/macro";
import type { AiProviderId } from "@meridian/contracts/providers";
import type { ChatCard, ChatCardAnchor } from "@meridian/thread-client";
import { ExternalLink } from "lucide-react";
import { createContext, memo, type ReactNode, useContext } from "react";
import type { UserTurnRecovery } from "@/client/chat-submissions/presentation";
import { FailureCard } from "@/components/app/FailureCard";
import { Button } from "@/components/ui/button";
import { PROVIDER_BILLING_URLS, providerName } from "@/features/providers/provider-names";
import { chatCardDetail, chatCardText } from "./chat-card-copy";

export type ChatCardHandlers = {
  retryReply: (turnId: string) => void;
  editMessage: (turnId: string) => void;
  tryAgainCompaction: (turnId: string) => void;
  retryLost: (turnId: string) => void;
  retryBriefStop: (turnId: string) => void;
  handBack: { retry: (requestId: string) => void; dismiss: (requestId: string) => void };
  sendNow: { retry: () => void; dismiss: () => void };
  control: { retry: (controlId: string) => void; stop: (controlId: string) => void };
  addUsage: () => void;
  byo: {
    openAiAccounts: () => void;
    switchToFlowCredits: (turnId: string, provider: AiProviderId) => void;
    usePausedApiKey: (provider: AiProviderId) => void;
    pausedByoProvider: AiProviderId | null;
    canSwitchToFlowCredits: (provider: AiProviderId) => boolean;
    switchingToFlowCredits: boolean;
  };
};

const ChatCardsContext = createContext<readonly ChatCard[]>([]);
const ChatCardHandlersContext = createContext<ChatCardHandlers | null>(null);

export function ChatCardsProvider({
  cards,
  handlers,
  children,
}: {
  cards: readonly ChatCard[];
  handlers: ChatCardHandlers;
  children: ReactNode;
}) {
  return (
    <ChatCardsContext.Provider value={cards}>
      <ChatCardHandlersContext.Provider value={handlers}>
        {children}
      </ChatCardHandlersContext.Provider>
    </ChatCardsContext.Provider>
  );
}

type AnchoredCardViewProps = {
  cards: readonly ChatCard[];
  recovery: UserTurnRecovery | null;
  wrapClassName?: string;
};

export function sameChatCardAnchor(a: ChatCardAnchor, b: ChatCardAnchor): boolean {
  if (typeof a === "string" || typeof b === "string") return a === b;
  if ("turn" in a) return "turn" in b && a.turn === b.turn;
  if ("message" in a) return "message" in b && a.message === b.message;
  return "queuedControl" in b && a.queuedControl === b.queuedControl;
}

export function sameChatCards(left: readonly ChatCard[], right: readonly ChatCard[]): boolean {
  const fields = {
    key: "value",
    failure: "failure",
    copy: "value",
    action: "value",
    anchor: "anchor",
    count: "value",
    text: "value",
    requestId: "value",
    byoProvider: "value",
  } satisfies Record<keyof ChatCard, "value" | "failure" | "anchor">;
  return (
    left.length === right.length &&
    left.every((card, index) => {
      const other = right[index];
      if (!other) return false;
      return (Object.keys(fields) as (keyof ChatCard)[]).every((field) => {
        if (fields[field] === "anchor") return sameChatCardAnchor(card.anchor, other.anchor);
        if (fields[field] === "failure") return sameFailure(card.failure, other.failure);
        return card[field] === other[field];
      });
    })
  );
}

function sameFailure(left: ChatCard["failure"], right: ChatCard["failure"]): boolean {
  const fields = {
    category: "value",
    source: "value",
    actionable: "value",
    cause: "cause",
  } satisfies Record<keyof ChatCard["failure"], "value" | "cause">;
  const causeFields = {
    code: "value",
    reason: "value",
    status: "value",
  } satisfies Record<keyof ChatCard["failure"]["cause"], "value">;
  return (Object.keys(fields) as (keyof ChatCard["failure"])[]).every((field) => {
    if (fields[field] !== "cause") return left[field] === right[field];
    return (Object.keys(causeFields) as (keyof ChatCard["failure"]["cause"])[]).every(
      (causeField) => left.cause[causeField] === right.cause[causeField],
    );
  });
}

export function useCardsAt(anchor: ChatCardAnchor): readonly ChatCard[] {
  return useContext(ChatCardsContext).filter((card) => sameChatCardAnchor(card.anchor, anchor));
}

function AnchoredCardsReader({
  anchor,
  recovery,
  wrapClassName,
}: {
  anchor: ChatCardAnchor;
  recovery?: UserTurnRecovery | null;
  wrapClassName?: string;
}) {
  const cards = useContext(ChatCardsContext).filter((card) =>
    sameChatCardAnchor(card.anchor, anchor),
  );
  return (
    <AnchoredCardViews cards={cards} recovery={recovery ?? null} wrapClassName={wrapClassName} />
  );
}

const AnchoredCardViews = memo(function AnchoredCardViews({
  cards,
  recovery,
  wrapClassName,
}: AnchoredCardViewProps) {
  if (cards.length === 0) return null;
  return <CardViewsWithHandlers cards={cards} recovery={recovery} wrapClassName={wrapClassName} />;
}, sameAnchoredCardViews);

function CardViewsWithHandlers({ cards, recovery, wrapClassName }: AnchoredCardViewProps) {
  const handlers = useContext(ChatCardHandlersContext);
  if (!handlers) return null;
  const views = cards.map((card) => (
    <CardView key={card.key} card={card} handlers={handlers} recovery={recovery} />
  ));
  return wrapClassName ? <div className={wrapClassName}>{views}</div> : views;
}

function sameAnchoredCardViews(
  previous: AnchoredCardViewProps,
  next: AnchoredCardViewProps,
): boolean {
  return (
    previous.recovery === next.recovery &&
    previous.wrapClassName === next.wrapClassName &&
    sameChatCards(previous.cards, next.cards)
  );
}

export const AnchoredCards = memo(AnchoredCardsReader, (previous, next) => {
  return (
    sameChatCardAnchor(previous.anchor, next.anchor) &&
    previous.recovery === next.recovery &&
    previous.wrapClassName === next.wrapClassName
  );
});
AnchoredCards.displayName = "AnchoredCards";

function CardView({
  card,
  handlers,
  recovery,
}: {
  card: ChatCard;
  handlers: ChatCardHandlers;
  recovery: UserTurnRecovery | null;
}) {
  const inline = typeof card.anchor !== "string" && !("turn" in card.anchor);
  const dismiss = card.action === "dismiss" ? dismissOf(card, handlers) : undefined;
  const pausedProvider = card.action === "add_usage" ? handlers.byo.pausedByoProvider : null;
  const pausedProviderName = pausedProvider ? providerName(pausedProvider) : null;
  const stackedRecovery = card.action === "byo_recovery" || pausedProvider !== null;
  const cardDetail =
    chatCardDetail(card) ??
    (pausedProviderName
      ? t`Your ${pausedProviderName} API key is paused. Switch to it to keep writing, or add Flow credits.`
      : null);
  return (
    <FailureCard
      tone="error"
      announce={false}
      inline={inline}
      onDismiss={dismiss}
      note={
        card.copy === "updates-disconnected" ? (
          <p>{t`Reload to see the latest replies.`}</p>
        ) : card.copy === "reply-declined" && card.text ? (
          <p className="text-xs text-muted-foreground break-words">{card.text}</p>
        ) : undefined
      }
    >
      {stackedRecovery ? (
        <div className="min-w-0 flex-1 space-y-1.5">
          <p data-chat-card={card.copy} data-failure-id={card.key}>
            {chatCardText(card)}
          </p>
          {cardDetail ? <p className="text-xs text-muted-foreground">{cardDetail}</p> : null}
          <CardAction card={card} handlers={handlers} recovery={recovery} />
        </div>
      ) : (
        <>
          <p
            className={inline ? undefined : "min-w-0 flex-1"}
            data-chat-card={card.copy}
            data-failure-id={card.key}
          >
            {chatCardText(card)}
          </p>
          <CardAction card={card} handlers={handlers} recovery={recovery} />
        </>
      )}
    </FailureCard>
  );
}

function dismissOf(card: ChatCard, handlers: ChatCardHandlers): (() => void) | undefined {
  if (card.copy === "send-now-failed") return handlers.sendNow.dismiss;
  const requestId = card.requestId;
  if (!requestId) return undefined;
  return () => handlers.handBack.dismiss(requestId);
}

function CardAction({
  card,
  handlers,
  recovery,
}: {
  card: ChatCard;
  handlers: ChatCardHandlers;
  recovery: UserTurnRecovery | null;
}) {
  const { anchor } = card;
  const button = (label: string, onClick: () => void, disabled?: boolean) => (
    <Button
      type="button"
      variant="outline"
      size="xs"
      data-chat-card-action={card.action}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  );
  switch (card.action) {
    case "reload":
      return button(t`Reload`, () => window.location.reload());
    case "add_usage":
      if (handlers.byo.pausedByoProvider) {
        const provider = handlers.byo.pausedByoProvider;
        const name = providerName(provider);
        return (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {button(
              t`Use ${name} API key`,
              () => handlers.byo.usePausedApiKey(provider),
              handlers.byo.switchingToFlowCredits,
            )}
            {button(t`Add credits`, handlers.addUsage)}
          </div>
        );
      }
      return button(t`Add credits`, handlers.addUsage);
    case "byo_recovery": {
      if (typeof anchor === "string" || !("turn" in anchor) || !card.byoProvider) return null;
      const turnId = anchor.turn;
      const provider = card.byoProvider;
      const name = providerName(provider);
      const showOpenAiAccounts = card.copy === "byo-auth-failed" || card.copy === "byo-unavailable";
      return (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {showOpenAiAccounts ? button(t`Open AI accounts`, handlers.byo.openAiAccounts) : null}
          {card.copy === "byo-credits-exhausted" ? (
            <Button
              asChild
              variant="outline"
              size="xs"
              data-chat-card-action="open_provider_billing"
            >
              <a href={PROVIDER_BILLING_URLS[provider]} target="_blank" rel="noreferrer">
                {t`Open ${name} billing`}
                <ExternalLink aria-hidden />
              </a>
            </Button>
          ) : null}
          {handlers.byo.canSwitchToFlowCredits(provider)
            ? button(
                t`Use Flow credits instead of ${name}`,
                () => handlers.byo.switchToFlowCredits(turnId, provider),
                handlers.byo.switchingToFlowCredits,
              )
            : null}
          {button(t`Retry`, () => handlers.retryReply(turnId))}
        </div>
      );
    }
    case "retry":
      if (typeof anchor !== "string" && "turn" in anchor) {
        const turnId = anchor.turn;
        return button(t`Retry`, () => handlers.retryReply(turnId));
      }
      if (typeof anchor !== "string" && "queuedControl" in anchor) {
        const controlId = anchor.queuedControl;
        return button(t`Retry`, () => handlers.control.retry(controlId));
      }
      return null;
    case "edit_message":
      if (typeof anchor !== "string" && "turn" in anchor) {
        const turnId = anchor.turn;
        return button(t`Edit message`, () => handlers.editMessage(turnId));
      }
      return null;
    case "try_again":
      return tryAgain(card, handlers, button);
    case "copy": {
      const text = recovery?.copyText;
      return text
        ? button(t`Copy message`, () => void navigator.clipboard.writeText(text).catch(reportError))
        : null;
    }
    case "edit_or_send":
      return (
        <>
          {recovery?.onRetry ? button(t`Retry`, recovery.onRetry) : null}
          {recovery?.onEdit ? button(t`Edit`, recovery.onEdit, recovery.busy) : null}
        </>
      );
    default:
      return null;
  }
}

function tryAgain(
  card: ChatCard,
  handlers: ChatCardHandlers,
  button: (label: string, onClick: () => void) => ReactNode,
): ReactNode {
  const label = t`Try again`;
  const { anchor } = card;
  if (typeof anchor !== "string" && "queuedControl" in anchor) {
    const controlId = anchor.queuedControl;
    return button(label, () => handlers.control.stop(controlId));
  }
  if (typeof anchor !== "string" && "turn" in anchor) {
    const turnId = anchor.turn;
    if (card.copy === "compaction-failed")
      return button(label, () => handlers.tryAgainCompaction(turnId));
    if (card.copy === "brief-stop-failed")
      return button(label, () => handlers.retryBriefStop(turnId));
    return button(label, () => handlers.retryLost(turnId));
  }
  if (card.copy === "send-now-failed") return button(label, handlers.sendNow.retry);
  const requestId = card.requestId;
  if (!requestId) return null;
  return button(label, () => handlers.handBack.retry(requestId));
}
