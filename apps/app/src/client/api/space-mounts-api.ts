import {
  apiProjectMountsPath,
  apiProjectPath,
  spaceMountsSchema,
} from "@meridian/contracts/protocol";
import { deleteRequest, getJson, patchJson, postJson } from "./http-client";

export type SpaceMountMode = "read" | "edit";
export type SpaceMountSummary = {
  nodeId: string;
  alias: string;
  name: string;
  targetSpaceId: string;
  targetName: string;
  mode: SpaceMountMode;
};

export type AttachSpaceMountInput = {
  targetSpaceId: string;
  alias?: string;
  mode: SpaceMountMode;
};

export type UpdateSpaceMountInput = {
  alias?: string;
  mode?: SpaceMountMode;
  restore?: true;
};

export type ExtractToSpaceInput = {
  folderPath: string;
  title: string;
  alias?: string;
  mode?: SpaceMountMode;
};

export type ExtractToSpaceResponse = {
  targetSpace: { id: string; title: string };
  mount: SpaceMountSummary;
  extractedDocumentCount: number;
};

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
  data: ExtractToSpaceInput,
  options?: RequestOptions,
): Promise<ExtractToSpaceResponse> {
  return postJson<ExtractToSpaceResponse>(`${apiProjectPath(projectId)}/extract-to-space`, data, {
    signal: options?.signal,
  });
}
