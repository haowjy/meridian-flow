import { plural, t } from "@lingui/core/macro";
import type { ChatCard } from "@meridian/thread-client";
import { controlStatusCopy, controlWithdrawFailedCopy } from "./thread-controls/control-copy";

export function chatCardText(card: ChatCard): string {
  switch (card.copy) {
    case "updates-disconnected":
      return t`Chat updates disconnected`;
    case "reply-failed":
      return t`Reply failed`;
    case "reply-declined":
      return t`The model provider refused this message`;
    case "byo-auth-failed":
      return t`Your Anthropic API key wasn't accepted.`;
    case "byo-limit-reached":
      return t`Your Anthropic limit was reached.`;
    case "byo-credits-exhausted":
      return t`Your Anthropic account is out of credit.`;
    case "byo-unavailable":
      return t`Your own Anthropic connection isn't available here.`;
    case "compaction-failed":
      return t`Couldn't summarize earlier messages`;
    case "brief-failed":
      return t`Handoff failed`;
    case "retry-refused":
      return t`Couldn't retry`;
    case "retry-lost":
      return t`Couldn't start the retry.`;
    case "brief-retry-lost":
      return t`Couldn't start a new brief.`;
    case "brief-stop-failed":
      return t`Couldn't stop the brief.`;
    case "stop-failed":
      return t`Couldn't stop the reply.`;
    case "send-now-failed":
      return t`Couldn't send now.`;
    case "branch-switch-failed":
      return t`Couldn't switch versions.`;
    case "hand-back-failed":
      return plural(card.count, {
        one: "Couldn't move your queued message.",
        other: "Couldn't move your queued messages.",
      });
    case "usage-blocked":
      return t`Out of credits`;
    case "send-unavailable":
      return t`Chat unavailable`;
    case "send-failed":
      return t`Couldn't send.`;
    case "compact-enqueue-failed":
      return controlStatusCopy({ kind: "compact" }, "failed");
    case "switch-draft-failed":
      return controlStatusCopy({ kind: "write_mode", mode: "draft" }, "failed");
    case "switch-direct-failed":
      return controlStatusCopy({ kind: "write_mode", mode: "direct" }, "failed");
    case "compact-withdraw-failed":
      return controlWithdrawFailedCopy({ kind: "compact" });
    case "switch-withdraw-failed":
      return controlWithdrawFailedCopy({ kind: "write_mode", mode: "draft" });
  }
}

export function chatCardDetail(card: ChatCard): string | null {
  switch (card.copy) {
    case "byo-credits-exhausted":
      return t`Add credit in Anthropic Console, or switch to Flow credits.`;
    case "byo-limit-reached":
      return t`Wait a moment, then Retry.`;
    default:
      return null;
  }
}
