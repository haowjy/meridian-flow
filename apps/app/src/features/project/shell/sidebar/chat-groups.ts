import type { ChatState, ChatStateKind, ThreadListItem } from "@meridian/contracts/protocol";
import { effectiveChatState } from "@/client/query/chat-state";

export type ChatGroups = {
  pinned: ThreadListItem[];
  scoped: ThreadListItem[];
  othersPinned: ThreadListItem[];
  others: ThreadListItem[];
  othersState: ChatStateKind;
  helpers: Map<string, ThreadListItem[]>;
  states: Map<string, ChatState>;
  replying: Set<string>;
};

const EMPTY_PENDING: ReadonlySet<string> = new Set();
const ROLLUP_RANK: Record<ChatStateKind, number> = {
  needs_you: 0,
  working: 1,
  your_turn: 2,
};

export function groupChats(
  threads: readonly ThreadListItem[],
  scopeWorkId: string | null,
  noWorkId: string | null,
  pinnedIds: ReadonlySet<string>,
  pendingSends: ReadonlySet<string> = EMPTY_PENDING,
): ChatGroups {
  const inScope = (thread: ThreadListItem) => (thread.workId ?? noWorkId) === scopeWorkId;
  const helpers = new Map<string, ThreadListItem[]>();
  for (const thread of threads) {
    if (thread.kind !== "subagent" || thread.spawnStatus !== "running" || !thread.parentThreadId)
      continue;
    const list = helpers.get(thread.parentThreadId) ?? [];
    list.push(thread);
    helpers.set(thread.parentThreadId, list);
  }
  const recent = threads
    .filter((thread) => thread.kind === "primary")
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
  const states = new Map<string, ChatState>();
  const replying = new Set<string>();
  const pinned: ThreadListItem[] = [];
  const scoped: ThreadListItem[] = [];
  const others: ThreadListItem[] = [];
  const othersPinned: ThreadListItem[] = [];
  let othersState: ChatStateKind = "your_turn";
  for (const thread of recent) {
    const state = effectiveChatState(thread.chatState, pendingSends.has(thread.id));
    if (state.state === "working") replying.add(thread.id);
    states.set(thread.id, state);
    const pin = pinnedIds.has(thread.id);
    if (inScope(thread)) (pin ? pinned : scoped).push(thread);
    else {
      (pin ? othersPinned : others).push(thread);
      if (ROLLUP_RANK[state.state] < ROLLUP_RANK[othersState]) othersState = state.state;
    }
  }
  return {
    pinned,
    scoped,
    othersPinned,
    others,
    othersState,
    helpers,
    states,
    replying,
  };
}
