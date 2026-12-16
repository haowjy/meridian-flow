import type {
  AgentCatalog,
  AgentFiles,
  AgentLevel,
  AgentsLevel,
  InspectImportRequest,
  InspectImportResponse,
  ThreadAgent,
  UpstreamFileResponse,
} from "@meridian/contracts/agents";
import {
  agentCatalogSchema,
  agentFilesSchema,
  agentPackageUpdatesSchema,
  inspectImportResponseSchema,
  savedAgentFileSchema,
  threadAgentSchema,
  upstreamFileResponseSchema,
} from "@meridian/contracts/agents";
import { apiThreadAgentPath } from "@meridian/contracts/protocol";
import { getJson, postBody, postJson } from "./http-client";

export async function listAgentCatalog(
  signal: AbortSignal,
  projectId?: string,
): Promise<AgentCatalog> {
  const query = projectId ? `?${new URLSearchParams({ projectId })}` : "";
  return getJson(`/api/agents${query}`, { signal, schema: agentCatalogSchema });
}

export async function listAgentFiles(signal: AbortSignal, projectId: string): Promise<AgentFiles> {
  const query = new URLSearchParams({ projectId });
  return getJson(`/api/agents/files?${query}`, { signal, schema: agentFilesSchema });
}

export function listAgentPackageUpdates(signal: AbortSignal, projectId: string) {
  const query = new URLSearchParams({ projectId });
  return getJson(`/api/agents/imports/updates?${query}`, {
    signal,
    schema: agentPackageUpdatesSchema,
  });
}

export async function readSavedAgentFile(
  signal: AbortSignal,
  file: { projectId?: string; level: AgentLevel; path: string },
): Promise<string> {
  const { projectId, level, path } = file;
  const query = new URLSearchParams({ level, path, ...(projectId ? { projectId } : {}) });
  return (
    await getJson(`/api/agents/saved-file?${query}`, { signal, schema: savedAgentFileSchema })
  ).text;
}

export function readThreadAgent(signal: AbortSignal, threadId: string): Promise<ThreadAgent> {
  return getJson(apiThreadAgentPath(threadId), { signal, schema: threadAgentSchema });
}

export function inspectAgentImport(
  request: InspectImportRequest,
  signal?: AbortSignal,
  archive?: Blob,
): Promise<InspectImportResponse> {
  return postImport("/api/agents/imports/inspect", request, archive, {
    signal,
    schema: inspectImportResponseSchema,
  });
}

function postImport<T>(
  url: string,
  request: InspectImportRequest,
  archive: Blob | undefined,
  options: Parameters<typeof postJson<T>>[2],
) {
  if (!archive) return postJson(url, request, options);
  const body = new FormData();
  body.set("request", JSON.stringify(request));
  body.set("archive", archive, "package.zip");
  return postBody(url, body, options);
}

export function readUpstreamAgentFile(
  signal: AbortSignal,
  file: { projectId?: string; level: AgentsLevel; path: string },
): Promise<UpstreamFileResponse> {
  const { projectId, level, path } = file;
  const query = new URLSearchParams({ level, path, ...(projectId ? { projectId } : {}) });
  return getJson(`/api/agents/upstream-file?${query}`, {
    signal,
    schema: upstreamFileResponseSchema,
  });
}
