import type { ChatState } from "@meridian/contracts/threads";

export interface ChatStateFacts {
  hasLease: boolean;
  hasQueuedWork: boolean;
  hasRunningSubagent: boolean;
  hasOpenAsk: boolean;
  blockedReason: "credits_exhausted" | null;
  coldAt: string | null;
  toReview: number;
}

export function deriveChatState(facts: ChatStateFacts): ChatState {
  const coldAt = facts.coldAt;
  const toReview = Math.max(0, facts.toReview);

  if (facts.hasLease) {
    return { state: "working", reason: null, coldAt, toReview };
  }
  if (facts.hasOpenAsk) {
    return { state: "needs_you", reason: "ask", coldAt, toReview };
  }
  if (facts.blockedReason === "credits_exhausted") {
    return { state: "needs_you", reason: "credits_exhausted", coldAt, toReview };
  }
  if (facts.hasQueuedWork || facts.hasRunningSubagent) {
    return { state: "working", reason: null, coldAt, toReview };
  }
  return { state: "your_turn", reason: null, coldAt, toReview };
}
