import type {
  CreateOutputCommentInput,
  PublicOutput,
  PublicOutputComment,
  PublicOutputComments,
  PublicOutputItem,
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
