import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import type {
  ConversationSearchCandidate,
  ConversationWindowMode,
  RawConversationWindow,
  ThreadRepositories,
} from "../ports/index.js";
import { resolveTranscriptSpans, type TranscriptOwner } from "./transcript-page.js";

export interface ReadConversationWindowOptions {
  mode: ConversationWindowMode;
  leafTurnIdOverride?: TurnId | null;
  userOnly?: boolean;
  includeSystemMessages?: boolean;
}

export interface ConversationWindowResult extends RawConversationWindow {
  owners: TranscriptOwner[];
}

export interface SearchConversationOptions {
  query: string;
  blockTypes: readonly string[];
  leafTurnIdOverride?: TurnId | null;
  userOnly?: boolean;
  from?: number;
  before?: number;
  afterOrdinal?: number;
  limit: number;
}

export interface ConversationSearchBatch {
  candidates: ConversationSearchCandidate[];
  owners: TranscriptOwner[];
}

export async function readConversationWindow(
  repos: Pick<ThreadRepositories, "readSnapshot" | "threads" | "turns">,
  thread: Thread,
  options: ReadConversationWindowOptions,
): Promise<ConversationWindowResult> {
  return repos.readSnapshot(async () => {
    const currentThread =
      (await repos.threads.findByIdIncludingDeleted(thread.id as ThreadId)) ?? thread;
    const resolution = await resolveTranscriptSpans(
      repos,
      currentThread,
      new Set(),
      options.leafTurnIdOverride,
    );
    const window = await repos.turns.readConversationWindow({
      spans: resolution.spans,
      mode: options.mode,
      userOnly: options.userOnly,
      includeSystemMessages: options.includeSystemMessages,
    });
    return {
      ...window,
      owners: resolution.owners,
    };
  });
}

export async function searchConversationCandidates(
  repos: Pick<ThreadRepositories, "readSnapshot" | "threads" | "turns">,
  thread: Thread,
  options: SearchConversationOptions,
): Promise<ConversationSearchBatch> {
  return repos.readSnapshot(async () => {
    const currentThread =
      (await repos.threads.findByIdIncludingDeleted(thread.id as ThreadId)) ?? thread;
    const resolution = await resolveTranscriptSpans(
      repos,
      currentThread,
      new Set(),
      options.leafTurnIdOverride,
    );
    const candidates = await repos.turns.searchConversationCandidates({
      spans: resolution.spans,
      query: options.query,
      blockTypes: options.blockTypes,
      userOnly: options.userOnly,
      from: options.from,
      before: options.before,
      afterOrdinal: options.afterOrdinal,
      limit: options.limit,
    });
    return {
      candidates,
      owners: resolution.owners,
    };
  });
}

export async function isTurnOnTranscript(
  repos: Pick<ThreadRepositories, "threads" | "turns">,
  thread: Thread,
  turnId: TurnId,
): Promise<boolean> {
  const currentThread =
    (await repos.threads.findByIdIncludingDeleted(thread.id as ThreadId)) ?? thread;
  const resolution = await resolveTranscriptSpans(repos, currentThread);
  return repos.turns.hasTranscriptTurn(resolution.spans, turnId);
}
