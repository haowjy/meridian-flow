import {
  type AttachSpaceMountInput,
  apiExtractToSpacePath,
  apiProjectMountsPath,
  type ExtractToSpaceRequest,
  type ExtractToSpaceResponse,
  extractToSpaceResponseSchema,
  type SpaceMountSummary,
  spaceMountsSchema,
  type UpdateSpaceMountInput,
} from "@meridian/contracts/protocol";
import { deleteRequest, getJson, patchJson, postJson } from "./http-client";

type RequestOptions = {
  signal?: AbortSignal;
};

export function listSpaceMounts(
  projectId: string,
  options?: RequestOptions,
): Promise<SpaceMountSummary[]> {
  return getJson<SpaceMountSummary[]>(apiProjectMountsPath(projectId), {
    signal: options?.signal,
    schema: spaceMountsSchema,
  });
}

export function attachSpaceMount(
  projectId: string,
  data: AttachSpaceMountInput,
  options?: RequestOptions,
): Promise<{ nodeId: string }> {
  return postJson<{ nodeId: string }>(apiProjectMountsPath(projectId), data, {
    signal: options?.signal,
  });
}

export async function updateSpaceMount(
  projectId: string,
  nodeId: string,
  data: UpdateSpaceMountInput,
  options?: RequestOptions,
): Promise<void> {
  await patchJson<null>(`${apiProjectMountsPath(projectId)}/${encodeURIComponent(nodeId)}`, data, {
    signal: options?.signal,
  });
}

export function detachSpaceMount(
  projectId: string,
  nodeId: string,
  options?: RequestOptions,
): Promise<void> {
  return deleteRequest(`${apiProjectMountsPath(projectId)}/${encodeURIComponent(nodeId)}`, {
    signal: options?.signal,
  });
}

export function extractToSpace(
  projectId: string,
  data: ExtractToSpaceRequest,
  options?: RequestOptions,
): Promise<ExtractToSpaceResponse> {
  return postJson<ExtractToSpaceResponse>(apiExtractToSpacePath(projectId), data, {
    signal: options?.signal,
    schema: extractToSpaceResponseSchema,
  });
}
