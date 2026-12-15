import {
  type AdmissionLookup,
  admissionLookupSchema,
  apiAvailableSkillsPath,
  apiThreadAdmissionPath,
  apiThreadBlockPath,
  apiThreadCancelPath,
  apiThreadControlsPath,
  apiThreadControlWithdrawPath,
  apiThreadForkPath,
  apiThreadHandoffBriefPath,
  apiThreadHandoffPath,
  apiThreadMessagePath,
  apiThreadModelRequestsDebugPath,
  apiThreadSkillsPath,
  apiThreadSnapshotPath,
  apiThreadSwapPreviewPath,
  apiThreadTranscriptPath,
  apiThreadTurnContextPreviewDebugPath,
  apiThreadTurnRetryPath,
  apiThreadWorkPath,
  type Block,
  type CancelTurnResponse,
  cancelTurnResponseSchema,
  deserializeTransport,
  enqueueThreadControlResponseSchema,
  type ForkThreadRequest,
  type HandoffBriefRetryRequest,
  type HandoffThreadRequest,
  type ModelRequestDebugListResponse,
  type ReplyRetryRequest,
  type ReplyRetryResponse,
  type RetireAdmissionResult,
  type SendMessageResponse,
  sendMessageResponseSchema,
  type Thread,
  type ThreadAvailableSkillsResponse,
  type ThreadSnapshotResponse,
  type TranscriptPagePathOptions,
  type TranscriptPageResponse,
  type Turn,
  type TurnContextPreview,
  threadAvailableSkillsResponseSchema,
  threadSnapshotSchema,
} from "@meridian/contracts/protocol";
import type {
  EnqueueThreadControlRequest,
  EnqueueThreadControlResponse,
  ThreadSwapPreview,
  ThreadSwapPreviewRequest,
  WithdrawThreadControlResponse,
} from "@meridian/contracts/threads";
import { threadSchema, threadSwapPreviewSchema, turnSchema } from "@meridian/contracts/threads";
import type { RebindThreadWorkRequest, RebindThreadWorkResponse } from "@meridian/contracts/works";

import type { HttpResult } from "@meridian/thread-client";
import {
  apiFetch,
  deleteJson,
  getJson,
  postJson,
  putJson,
  readResponsePayload,
} from "./http-client";

export type AppendUserMessageInput = {
  threadId: string;
  submissionId: string;
  blocks: readonly import("@meridian/contracts/protocol").UserMessageBlock[];
  references: readonly import("@meridian/contracts/protocol").SubmittedReference[];
  activatedSkillSlugs?: readonly string[];
  editOfTurnId?: string;
};

type CancelTurnInput = {
  threadId: string;
  turnId: string;
  reason?: string;
};

type GetThreadSnapshotInput = {
  threadId: string;
  after?: string;
  limit?: number;
};

export const INITIAL_SNAPSHOT_TURN_LIMIT = 50;

export function forkThread(sourceThreadId: string, request: ForkThreadRequest): Promise<Thread> {
  return postJson(apiThreadForkPath(sourceThreadId), request, { schema: threadSchema });
}

export function handoffThread(
  sourceThreadId: string,
  request: HandoffThreadRequest,
): Promise<Thread> {
  return postJson(apiThreadHandoffPath(sourceThreadId), request, { schema: threadSchema });
}

export function previewThreadSwap(
  threadId: string,
  request: ThreadSwapPreviewRequest,
  signal?: AbortSignal,
): Promise<ThreadSwapPreview> {
  return postJson(apiThreadSwapPreviewPath(threadId), request, {
    schema: threadSwapPreviewSchema,
    signal,
  });
}

export function retryHandoffBrief(
  threadId: string,
  request: HandoffBriefRetryRequest,
): Promise<Turn> {
  return postJson(apiThreadHandoffBriefPath(threadId), request, { schema: turnSchema });
}

export function retryReply(
  threadId: string,
  failedTurnId: string,
  request: ReplyRetryRequest,
): Promise<ReplyRetryResponse> {
  return postJson(apiThreadTurnRetryPath(threadId, failedTurnId), request);
}

export function readThreadTranscript(
  threadId: string,
  options: TranscriptPagePathOptions,
  signal?: AbortSignal,
): Promise<TranscriptPageResponse> {
  return getJson(apiThreadTranscriptPath(threadId, options), { signal });
}

export function appendUserMessage({
  data,
  signal,
}: {
  data: AppendUserMessageInput;
  signal?: AbortSignal;
}): Promise<SendMessageResponse> {
  return postJson(apiThreadMessagePath(data.threadId), data, {
    signal,
    schema: sendMessageResponseSchema,
  });
}

export function listThreadAvailableSkills(
  threadId: string,
  signal?: AbortSignal,
): Promise<ThreadAvailableSkillsResponse> {
  return getJson(apiThreadSkillsPath(threadId), {
    signal,
    schema: threadAvailableSkillsResponseSchema,
  });
}

export function listSelectionAvailableSkills(
  input: { projectId?: string | null },
  signal?: AbortSignal,
): Promise<ThreadAvailableSkillsResponse> {
  return getJson(apiAvailableSkillsPath(input), {
    signal,
    schema: threadAvailableSkillsResponseSchema,
  });
}

export function lookupUserMessageAdmission(input: {
  threadId: string;
  submissionId: string;
  signal?: AbortSignal;
}): Promise<AdmissionLookup> {
  return getJson(apiThreadAdmissionPath(input.threadId, input.submissionId), {
    signal: input.signal,
    schema: admissionLookupSchema,
  });
}

export function retireUserMessageAdmission(input: {
  threadId: string;
  submissionId: string;
  signal?: AbortSignal;
}): Promise<RetireAdmissionResult> {
  return deleteJson(apiThreadAdmissionPath(input.threadId, input.submissionId), {
    signal: input.signal,
  });
}

export function cancelTurn({ data }: { data: CancelTurnInput }): Promise<CancelTurnResponse> {
  return postJson(
    apiThreadCancelPath(data.threadId, data.turnId),
    {
      reason: data.reason,
    },
    { schema: cancelTurnResponseSchema },
  );
}

export function stopSandboxTask(
  threadId: string,
  taskId: string,
): Promise<{ ok: boolean; status: string }> {
  return postJson(`/api/threads/${threadId}/sandbox-tasks/${encodeURIComponent(taskId)}/stop`, {});
}

export async function postCommand(path: string, body: unknown): Promise<HttpResult> {
  try {
    const response = await apiFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await readResponsePayload(response);
    return {
      status: response.status,
      body: response.ok ? deserializeTransport(payload) : payload,
    };
  } catch {
    return { status: null };
  }
}
export function enqueueThreadControl(
  threadId: string,
  request: EnqueueThreadControlRequest,
  options?: { signal?: AbortSignal },
): Promise<EnqueueThreadControlResponse> {
  return postJson(apiThreadControlsPath(threadId), request, {
    ...options,
    schema: enqueueThreadControlResponseSchema.refine((answer) => answer.id === request.id),
  });
}

export function withdrawThreadControl(
  threadId: string,
  controlId: string,
): Promise<WithdrawThreadControlResponse> {
  return postJson(apiThreadControlWithdrawPath(threadId, controlId), {});
}

export async function getThreadSnapshot({
  data,
  signal,
}: {
  data: GetThreadSnapshotInput;
  signal?: AbortSignal;
}): Promise<ThreadSnapshotResponse> {
  return getJson(
    apiThreadSnapshotPath(data.threadId, {
      after: data.after,
      limit: data.limit ?? INITIAL_SNAPSHOT_TURN_LIMIT,
    }),
    {
      signal,
      schema: threadSnapshotSchema,
    },
  );
}

export async function getThreadBlock(
  threadId: string,
  blockId: string,
  signal?: AbortSignal,
): Promise<Block> {
  const response = await getJson<{ block: Block }>(apiThreadBlockPath(threadId, blockId), {
    signal,
  });
  return response.block;
}

export function rebindThreadWork(
  threadId: string,
  body: RebindThreadWorkRequest,
): Promise<RebindThreadWorkResponse> {
  return putJson(apiThreadWorkPath(threadId), {
    workId: body.workId,
  });
}

export function getThreadModelRequestDebugRecords({
  data,
}: {
  data: { threadId: string; turnId?: string; gatewayCallId?: string };
}): Promise<ModelRequestDebugListResponse> {
  return getJson<ModelRequestDebugListResponse>(
    apiThreadModelRequestsDebugPath(data.threadId, {
      turnId: data.turnId,
      gatewayCallId: data.gatewayCallId,
    }),
  );
}

export function getThreadTurnContextPreview({
  data,
}: {
  data: { threadId: string };
}): Promise<TurnContextPreview> {
  return getJson<TurnContextPreview>(apiThreadTurnContextPreviewDebugPath(data.threadId));
}
