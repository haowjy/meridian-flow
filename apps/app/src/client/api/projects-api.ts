import type { CommandBody } from "@meridian/contracts/commands";
import type { ProjectDto as Project, ProjectListItem } from "@meridian/contracts/projects";
import type {
  ChatUploadsResult,
  DocumentTrashEntry,
  EmptyTrashRequest,
  EmptyTrashResponse,
  ListTrashResponse,
  ProjectChatFeedPage,
  ProjectChatSummary,
} from "@meridian/contracts/protocol";
import {
  API_PROJECTS_PATH,
  apiProjectChatFeedPath,
  apiProjectChatSummaryPath,
  apiProjectContextLineagePath,
  apiProjectDocumentReadPath,
  apiProjectPath,
  apiProjectThreadsPath,
  apiProjectWorksPath,
  type ContextReadResponse,
  type CreateProjectRequest,
  type CreateProjectResponse,
  type CreateThreadRequest,
  type CreateThreadResponse,
  contextReadResponseSchema,
  type LineageInfo,
  type ListProjectsResponse,
  type ListProjectThreadsResponse,
  type ListWorksResponse,
  type ThreadListItem,
  type Work,
} from "@meridian/contracts/protocol";
import { threadSchema } from "@meridian/contracts/threads";
import type { UpdateWorkRequest, WorkAnswer } from "@meridian/contracts/works";
import { workAnswerSchema, workSchema, worksSnapshotSchema } from "@meridian/contracts/works";

import { deleteJson, getJson, patchJson, postJson } from "./http-client";

type RequestInitOptions = {
  origin?: string;
  headers?: HeadersInit;
  keepalive?: boolean;
  signal?: AbortSignal;
};

function withCommandId<T extends object>(data: T): CommandBody<T> {
  return { ...data, commandId: crypto.randomUUID() };
}

function urlFor(path: string, init?: RequestInitOptions): string {
  return init?.origin ? new URL(path, init.origin).toString() : path;
}

export function getProjectChatFeed(
  projectId: string,
  cursor?: string | null,
  signal?: AbortSignal,
  favorite = false,
  search: string | null = null,
  workId: string | null = null,
  options?: { excludeWorkId?: string | null; noWork?: boolean; pinnedFirst?: boolean },
): Promise<ProjectChatFeedPage> {
  return getJson<ProjectChatFeedPage>(
    apiProjectChatFeedPath(projectId, {
      cursor,
      favorite,
      search,
      workId,
      excludeWorkId: options?.excludeWorkId,
      noWork: options?.noWork,
      pinnedFirst: options?.pinnedFirst,
    }),
    { signal },
  );
}

export function getProjectChatSummary(
  projectId: string,
  options?: { excludeWorkId?: string | null; noWork?: boolean },
  signal?: AbortSignal,
): Promise<ProjectChatSummary> {
  return getJson<ProjectChatSummary>(
    apiProjectChatSummaryPath(projectId, {
      excludeWorkId: options?.excludeWorkId,
      noWork: options?.noWork,
    }),
    { signal },
  );
}

export async function listProjects(init?: RequestInitOptions): Promise<ProjectListItem[]> {
  const response = await getJson<ListProjectsResponse>(urlFor(API_PROJECTS_PATH, init), {
    headers: init?.headers,
  });
  return response.projects;
}

export async function listProjectThreads(
  projectId: string,
  init?: RequestInitOptions,
): Promise<ThreadListItem[]> {
  const response = await getJson<ListProjectThreadsResponse>(
    urlFor(apiProjectThreadsPath(projectId), init),
    { headers: init?.headers, signal: init?.signal },
  );
  return response.threads;
}

export async function listProjectWorks(
  projectId: string,
  options?: RequestInitOptions,
): Promise<ListWorksResponse> {
  const path = apiProjectWorksPath(projectId);
  return getJson<ListWorksResponse>(urlFor(path, options), {
    headers: options?.headers,
    signal: options?.signal,
    schema: worksSnapshotSchema,
  });
}

export function updateWork(
  workId: string,
  data: UpdateWorkRequest,
  init?: RequestInitOptions,
): Promise<WorkAnswer> {
  return patchJson<WorkAnswer>(urlFor(`/api/works/${workId}`, init), withCommandId(data), {
    headers: init?.headers,
    schema: workAnswerSchema,
    signal: init?.signal,
  });
}

export function restoreWork(workId: string, init?: RequestInitOptions): Promise<Work> {
  return postJson<Work>(urlFor(`/api/works/${workId}/restore`, init), withCommandId({}), {
    headers: init?.headers,
    schema: workSchema,
    signal: init?.signal,
  });
}

export async function getProject(projectId: string, init?: RequestInitOptions): Promise<Project> {
  return getJson(urlFor(apiProjectPath(projectId), init), { headers: init?.headers });
}

export async function getChatUploadFacts(
  projectId: string,
  chatId: string,
  signal?: AbortSignal,
): Promise<ChatUploadsResult> {
  return getJson(
    `${apiProjectPath(projectId)}/context/chat-uploads?chatId=${encodeURIComponent(chatId)}`,
    { signal },
  );
}

export async function createProject(
  data: CreateProjectRequest,
  init?: RequestInitOptions,
): Promise<CreateProjectResponse> {
  return postJson<CreateProjectResponse>(urlFor(API_PROJECTS_PATH, init), withCommandId(data), {
    headers: init?.headers,
  });
}

export async function createProjectThread(
  projectId: string,
  data: Omit<CreateThreadRequest, "projectId">,
  init?: RequestInitOptions,
): Promise<CreateThreadResponse> {
  return postJson<CreateThreadResponse>(urlFor(apiProjectThreadsPath(projectId), init), data, {
    schema: threadSchema,
    headers: init?.headers,
    signal: init?.signal,
  });
}

export function getTrash(projectId: string, init?: RequestInitOptions): Promise<ListTrashResponse> {
  return getJson(urlFor(`/api/projects/${encodeURIComponent(projectId)}/context/trash`, init), {
    headers: init?.headers,
    signal: init?.signal,
  });
}

export function emptyTrash(
  projectId: string,
  body: EmptyTrashRequest,
  signal: AbortSignal,
): Promise<EmptyTrashResponse> {
  return deleteJson(`/api/projects/${encodeURIComponent(projectId)}/context/trash`, {
    body,
    signal,
  });
}

export function getTrashedDocument(
  projectId: string,
  documentId: string,
  init?: RequestInitOptions,
): Promise<DocumentTrashEntry> {
  return getJson(
    urlFor(
      `/api/projects/${encodeURIComponent(projectId)}/context/trash/${encodeURIComponent(documentId)}`,
      init,
    ),
    { headers: init?.headers, signal: init?.signal },
  );
}

export async function getProjectDocumentRead(
  projectId: string,
  documentId: string,
  init?: RequestInitOptions,
): Promise<ContextReadResponse> {
  return getJson<ContextReadResponse>(
    urlFor(apiProjectDocumentReadPath(projectId, documentId), init),
    {
      headers: init?.headers,
      signal: init?.signal,
      schema: contextReadResponseSchema,
    },
  );
}

export async function getContextLineage(
  projectId: string,
  rootThreadId: string,
  signal?: AbortSignal,
): Promise<LineageInfo> {
  return getJson<LineageInfo>(apiProjectContextLineagePath(projectId, rootThreadId), { signal });
}
