import { t } from "@lingui/core/macro";
import type { ChatNeedsYouReason, ChatStateKind } from "@meridian/contracts/protocol";
import { MessageSquare } from "lucide-react";

export function needsYouLabel(reason: ChatNeedsYouReason | null): string {
  if (reason === "ask") return t`Asking you a question`;
  if (reason === "credits_exhausted") return t`Out of credits`;
  return t`Needs you`;
}

export function ChatStateMark({
  state,
  reason = null,
}: {
  state: ChatStateKind;
  reason?: ChatNeedsYouReason | null;
}) {
  if (state === "working") {
    return (
      <span
        role="img"
        aria-label={t`Working`}
        title={t`Working`}
        className="size-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-border-subtle border-t-muted-foreground motion-reduce:animate-none"
      />
    );
  }
  if (state === "needs_you") {
    const label = needsYouLabel(reason);
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className="size-2 shrink-0 rounded-full bg-warning"
      />
    );
  }
  return null;
}

export function ChatTabIcon({
  state,
  reason = null,
}: {
  state: ChatStateKind;
  reason?: ChatNeedsYouReason | null;
}) {
  if (state === "your_turn") {
    return <MessageSquare aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return (
    <span className="inline-flex size-3.5 shrink-0 items-center justify-center">
      <ChatStateMark state={state} reason={reason} />
    </span>
  );
}
