import type {
  CreateOutputInput,
  CreateOutputTokenInput,
  OutputCommentStatus,
  OutputCommentSummary,
  OutputTargetSummary,
  OutputTokenSummary,
  SpaceSnapshotSummary,
  UpdateOutputInput,
} from "@meridian/contracts/outputs";
import { deleteRequest, getJson, patchJson, postJson } from "./http-client";

type RequestOptions = {
  signal?: AbortSignal;
};

export type CreateOutputTokenResponse = {
  token: string;
  summary: OutputTokenSummary;
};

function outputsBase(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/outputs`;
}

function outputBase(projectId: string, outputId: string): string {
  return `${outputsBase(projectId)}/${encodeURIComponent(outputId)}`;
}

export async function listOutputs(
  projectId: string,
  options?: RequestOptions,
): Promise<OutputTargetSummary[]> {
  const response = await getJson<{ outputs: OutputTargetSummary[] }>(outputsBase(projectId), {
    signal: options?.signal,
  });
  return response.outputs;
}

export async function createOutput(
  projectId: string,
  input: CreateOutputInput,
  options?: RequestOptions,
): Promise<OutputTargetSummary> {
  const response = await postJson<{ output: OutputTargetSummary }>(outputsBase(projectId), input, {
    signal: options?.signal,
  });
  return response.output;
}

export async function getOutput(
  projectId: string,
  outputId: string,
  options?: RequestOptions,
): Promise<OutputTargetSummary> {
  const response = await getJson<{ output: OutputTargetSummary }>(outputBase(projectId, outputId), {
    signal: options?.signal,
  });
  return response.output;
}

export async function updateOutput(
  projectId: string,
  outputId: string,
  input: UpdateOutputInput,
  options?: RequestOptions,
): Promise<OutputTargetSummary> {
  const response = await patchJson<{ output: OutputTargetSummary }>(
    outputBase(projectId, outputId),
    input,
    { signal: options?.signal },
  );
  return response.output;
}

export function revokeOutput(
  projectId: string,
  outputId: string,
  options?: RequestOptions,
): Promise<void> {
  return deleteRequest(outputBase(projectId, outputId), { signal: options?.signal });
}

export async function publishOutput(
  projectId: string,
  outputId: string,
  options?: RequestOptions,
): Promise<SpaceSnapshotSummary> {
  const response = await postJson<{ snapshot: SpaceSnapshotSummary }>(
    `${outputBase(projectId, outputId)}/publish`,
    {},
    { signal: options?.signal },
  );
  return response.snapshot;
}

export async function listOutputSnapshots(
  projectId: string,
  outputId: string,
  options?: RequestOptions,
): Promise<SpaceSnapshotSummary[]> {
  const response = await getJson<{ snapshots: SpaceSnapshotSummary[] }>(
    `${outputBase(projectId, outputId)}/snapshots`,
    { signal: options?.signal },
  );
  return response.snapshots;
}

export async function listOutputTokens(
  projectId: string,
  outputId: string,
  options?: RequestOptions,
): Promise<OutputTokenSummary[]> {
  const response = await getJson<{ tokens: OutputTokenSummary[] }>(
    `${outputBase(projectId, outputId)}/tokens`,
    { signal: options?.signal },
  );
  return response.tokens;
}

export function createOutputToken(
  projectId: string,
  outputId: string,
  input: CreateOutputTokenInput,
  options?: RequestOptions,
): Promise<CreateOutputTokenResponse> {
  return postJson<CreateOutputTokenResponse>(`${outputBase(projectId, outputId)}/tokens`, input, {
    signal: options?.signal,
  });
}

export function revokeOutputToken(
  projectId: string,
  outputId: string,
  tokenId: string,
  options?: RequestOptions,
): Promise<void> {
  return deleteRequest(`${outputBase(projectId, outputId)}/tokens/${encodeURIComponent(tokenId)}`, {
    signal: options?.signal,
  });
}

export async function listOutputComments(
  projectId: string,
  outputId: string,
  options?: RequestOptions,
): Promise<OutputCommentSummary[]> {
  const response = await getJson<{ comments: OutputCommentSummary[] }>(
    `${outputBase(projectId, outputId)}/comments`,
    { signal: options?.signal },
  );
  return response.comments;
}

export async function updateOutputComment(
  projectId: string,
  outputId: string,
  commentId: string,
  status: OutputCommentStatus,
  options?: RequestOptions,
): Promise<OutputCommentSummary> {
  const response = await patchJson<{ comment: OutputCommentSummary }>(
    `${outputBase(projectId, outputId)}/comments/${encodeURIComponent(commentId)}`,
    { status },
    { signal: options?.signal },
  );
  return response.comment;
}

export function authorOutputBundleUrl(projectId: string, outputId: string): string {
  return `${outputBase(projectId, outputId)}/bundle.zip`;
}
