import type {
  AgentCatalog,
  AgentFiles,
  AgentLevel,
  AgentsLevel,
  ImportPackageRequest,
  ImportPackageResponse,
  InspectImportRequest,
  InspectImportResponse,
  RevertPackageRequest,
  SaveAgentsRequest,
  SaveOutcome,
  ThreadAgent,
  UndoRevertRequest,
  UndoImportRequest,
  UndoImportResponse,
  UndoUpdateRequest,
  UndoUpdateResponse,
  UpdateImportRequest,
  UpdateImportResponse,
  UpstreamFileResponse,
} from "@meridian/contracts/agents";
import {
  agentCatalogSchema,
  agentFilesSchema,
  importPackageResponseSchema,
  inspectImportResponseSchema,
  revertPackageResponseSchema,
  saveAgentsResponseSchema,
  savedAgentFileSchema,
  threadAgentSchema,
  undoRevertResponseSchema,
  undoImportResponseSchema,
  undoSaveResponseSchema,
  undoUpdateResponseSchema,
  updateImportResponseSchema,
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

export async function saveAgentPackages(
  projectId: string,
  packages: SaveAgentsRequest["packages"],
): Promise<SaveOutcome[]> {
  const body: SaveAgentsRequest = { projectId, packages };
  return (await postJson("/api/agents/save", body, { schema: saveAgentsResponseSchema })).outcomes;
}

export async function undoAgentSave(projectId: string, level: AgentsLevel, saveId: string) {
  return postJson(
    "/api/agents/save/undo",
    { projectId, level, saveId },
    { schema: undoSaveResponseSchema },
  );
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

export function importAgentPackage(
  request: ImportPackageRequest,
  archive?: Blob,
): Promise<ImportPackageResponse> {
  return postImport("/api/agents/imports", request, archive, {
    schema: importPackageResponseSchema,
  });
}

export function undoAgentImport(request: UndoImportRequest): Promise<UndoImportResponse> {
  return postJson("/api/agents/imports/undo", request, { schema: undoImportResponseSchema });
}

function postImport<T>(
  url: string,
  request: InspectImportRequest | ImportPackageRequest,
  archive: Blob | undefined,
  options: Parameters<typeof postJson<T>>[2],
) {
  if (!archive) return postJson(url, request, options);
  const body = new FormData();
  body.set("request", JSON.stringify(request));
  body.set("archive", archive, "package.zip");
  return postBody(url, body, options);
}

export function updateAgentImport(request: UpdateImportRequest): Promise<UpdateImportResponse> {
  return postJson("/api/agents/imports/update", request, { schema: updateImportResponseSchema });
}

export function undoAgentUpdate(request: UndoUpdateRequest): Promise<UndoUpdateResponse> {
  return postJson("/api/agents/imports/update/undo", request, { schema: undoUpdateResponseSchema });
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

export function revertAgentPackage(request: RevertPackageRequest, signal: AbortSignal) {
  return postJson("/api/agents/revert", request, { schema: revertPackageResponseSchema, signal });
}

export function undoAgentRevert(request: UndoRevertRequest, signal: AbortSignal) {
  return postJson("/api/agents/revert/undo", request, { schema: undoRevertResponseSchema, signal });
}
