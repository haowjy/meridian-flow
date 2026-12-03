import type {
  CreateOutputCommentInput,
  CreatePlaySessionResponse,
  PlaySessionState,
  PlaySessionSummary,
  PublicOutput,
  PublicOutputComment,
  PublicOutputComments,
  PublicOutputItem,
  RoleplayTurnRequest,
  RoleplayTurnResponse,
  WebGameManifest,
} from "@meridian/contracts/outputs";
import { errorMessageFromPayload, HttpResponseError, readResponsePayload } from "./http-client";
import { meridianApiErrorFromPayload } from "./meridian-error";

type RequestOptions = {
  signal?: AbortSignal;
};

function publicBase(slugOrToken: string): string {
  return `/api/public/outputs/${encodeURIComponent(slugOrToken)}`;
}

function encodeItemKeyPath(itemKey: string): string {
  return itemKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

async function publicRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    referrerPolicy: "no-referrer",
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    const structured = meridianApiErrorFromPayload(payload, response.status, response.headers);
    if (structured) throw structured;
    throw new HttpResponseError(
      errorMessageFromPayload(payload, response.status),
      response.status,
      payload,
      response.headers,
    );
  }
  return payload as T;
}

export function publicOutputItemUrl(
  slugOrToken: string,
  itemKey: string,
  snapshotId?: string,
): string {
  const base = `${publicBase(slugOrToken)}/items/${encodeItemKeyPath(itemKey)}`;
  return snapshotId ? `${base}?snapshotId=${encodeURIComponent(snapshotId)}` : base;
}

export function publicOutputAssetUrl(
  slugOrToken: string,
  itemKey: string,
  snapshotId?: string,
): string {
  const base = `${publicBase(slugOrToken)}/assets/${encodeItemKeyPath(itemKey)}`;
  return snapshotId ? `${base}?snapshotId=${encodeURIComponent(snapshotId)}` : base;
}

export function publicOutputRssUrl(slugOrToken: string): string {
  return `${publicBase(slugOrToken)}/rss.xml`;
}

export function publicOutputBundleUrl(slugOrToken: string): string {
  return `${publicBase(slugOrToken)}/bundle.zip`;
}

export function getPublicOutput(
  slugOrToken: string,
  options?: RequestOptions,
): Promise<PublicOutput> {
  return publicRequest<PublicOutput>(publicBase(slugOrToken), {
    method: "GET",
    signal: options?.signal,
  });
}

export function getPublicOutputItem(
  slugOrToken: string,
  itemKey: string,
  options?: RequestOptions & { snapshotId?: string },
): Promise<PublicOutputItem> {
  return publicRequest<PublicOutputItem>(
    publicOutputItemUrl(slugOrToken, itemKey, options?.snapshotId),
    {
      method: "GET",
      signal: options?.signal,
    },
  );
}

export function fetchPublicItemByUrl(
  url: string,
  options?: RequestOptions,
): Promise<PublicOutputItem> {
  return publicRequest<PublicOutputItem>(url, {
    method: "GET",
    signal: options?.signal,
  });
}

export async function listPublicOutputComments(
  slugOrToken: string,
  options?: RequestOptions,
): Promise<PublicOutputComment[]> {
  const response = await publicRequest<PublicOutputComments>(
    `${publicBase(slugOrToken)}/comments`,
    {
      method: "GET",
      signal: options?.signal,
    },
  );
  return response.comments;
}

export async function createPublicOutputComment(
  slugOrToken: string,
  input: CreateOutputCommentInput,
  options?: RequestOptions,
): Promise<PublicOutputComment> {
  const response = await publicRequest<{ comment: PublicOutputComment }>(
    `${publicBase(slugOrToken)}/comments`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: options?.signal,
    },
  );
  return response.comment;
}

export function getPublicGameManifest(
  slugOrToken: string,
  options?: RequestOptions,
): Promise<WebGameManifest> {
  return publicRequest<WebGameManifest>(`${publicBase(slugOrToken)}/game/manifest`, {
    method: "GET",
    signal: options?.signal,
  });
}

export function createWebGameSession(
  slugOrToken: string,
  options?: RequestOptions,
): Promise<CreatePlaySessionResponse> {
  return publicRequest<CreatePlaySessionResponse>(`${publicBase(slugOrToken)}/play-sessions`, {
    method: "POST",
    signal: options?.signal,
  });
}

export async function getWebGameSession(
  slugOrToken: string,
  sessionId: string,
  options?: RequestOptions & { playerToken?: string },
): Promise<PlaySessionSummary> {
  const headers: Record<string, string> = {};
  if (options?.playerToken) {
    headers["X-Play-Session-Token"] = options.playerToken;
  }
  const response = await publicRequest<{ session: PlaySessionSummary }>(
    `${publicBase(slugOrToken)}/play-sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "GET",
      headers,
      signal: options?.signal,
    },
  );
  return response.session;
}

export async function saveWebGameSession(
  slugOrToken: string,
  sessionId: string,
  state: PlaySessionState,
  options?: RequestOptions & { playerToken?: string },
): Promise<PlaySessionSummary> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options?.playerToken) {
    headers["X-Play-Session-Token"] = options.playerToken;
  }
  const response = await publicRequest<{ session: PlaySessionSummary }>(
    `${publicBase(slugOrToken)}/play-sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify({ state }),
      signal: options?.signal,
    },
  );
  return response.session;
}

export function createRoleplaySession(
  slugOrToken: string,
  options?: RequestOptions,
): Promise<CreatePlaySessionResponse> {
  return publicRequest<CreatePlaySessionResponse>(`${publicBase(slugOrToken)}/roleplay/sessions`, {
    method: "POST",
    signal: options?.signal,
  });
}

export async function getRoleplaySession(
  slugOrToken: string,
  sessionId: string,
  options?: RequestOptions,
): Promise<PlaySessionSummary> {
  const response = await publicRequest<{ session: PlaySessionSummary }>(
    `${publicBase(slugOrToken)}/roleplay/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "GET",
      signal: options?.signal,
    },
  );
  return response.session;
}

export function runRoleplayTurn(
  slugOrToken: string,
  sessionId: string,
  input: RoleplayTurnRequest,
  options?: RequestOptions,
): Promise<RoleplayTurnResponse> {
  return publicRequest<RoleplayTurnResponse>(
    `${publicBase(slugOrToken)}/roleplay/sessions/${encodeURIComponent(sessionId)}/turns`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: options?.signal,
    },
  );
}
