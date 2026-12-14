import type {
  ImportDetail,
  ImportFilesFinishEntry,
  ImportFilesResult,
  ImportFilesStartResult,
  ImportPickedInput,
  ImportRefusalCode,
  ImportSelection,
  ImportSkipsInput,
  ImportSummary,
} from "@meridian/contracts";
import { apiProjectPath } from "@meridian/contracts/protocol";
import { sha256File } from "@/features/import/local-read";
import { putFile } from "./direct-upload";
import { apiFetch, readResponsePayload } from "./http-client";
import { uploadNetworkMessage } from "./upload-request";

export class ImportRequestError extends Error {
  readonly name = "ImportRequestError";
  constructor(
    readonly status: number,
    readonly code: ImportRefusalCode | null,
    readonly params: Record<string, number> | undefined,
    message: string,
  ) {
    super(message);
  }
}

function importsPath(projectId: string, importId?: string): string {
  const base = `${apiProjectPath(projectId)}/imports`;
  return importId ? `${base}/${encodeURIComponent(importId)}` : base;
}

function requestError(status: number, payload: unknown) {
  const data =
    typeof payload === "object" && payload !== null && "data" in payload
      ? (payload as { data?: { code?: ImportRefusalCode; params?: Record<string, number> } }).data
      : undefined;
  return new ImportRequestError(
    status,
    data?.code ?? null,
    data?.params,
    `Import request failed: ${status}`,
  );
}

async function request<T>(url: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch(url, init);
  } catch (cause) {
    if (init.signal?.aborted) throw cause;
    throw new ImportRequestError(0, null, undefined, uploadNetworkMessage());
  }
  const payload = await readResponsePayload(response);
  if (!response.ok) throw requestError(response.status, payload);
  return payload as T;
}

export function createImport(projectId: string, selection: ImportSelection, signal?: AbortSignal) {
  return request<ImportSummary>(importsPath(projectId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(selection),
    signal,
  });
}
const PUT_CONCURRENCY = 4;

export interface ImportFilesSendResult {
  summary?: ImportSummary;
  entries: ImportFilesResult["entries"];
  failed?: { entryId: number; cause: unknown }[];
}

const RETRYABLE_FINISH_CODES = new Set<ImportRefusalCode>([
  "storage_failed",
  "not_uploaded",
  "size_mismatch",
]);

function startImportSlots(
  base: string,
  parts: readonly { entryId: number; file: Blob }[],
  signal?: AbortSignal,
) {
  return request<ImportFilesStartResult>(`${base}/files/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      entries: parts.map((part) => ({
        entryId: part.entryId,
        sizeBytes: part.file.size,
      })),
    }),
    signal,
  });
}

/** Uploads import files directly to object storage via signed PUT, then receipts the batch. */
export async function sendImportFiles(
  projectId: string,
  importId: string,
  parts: readonly { entryId: number; file: Blob; name: string; changed?: boolean }[],
  signal?: AbortSignal,
  onProgress?: (bytes: number) => void,
  attempt = 0,
): Promise<ImportFilesSendResult> {
  const base = importsPath(projectId, importId);
  const byId = new Map(parts.map((part) => [part.entryId, part]));
  const started = await startImportSlots(base, parts, signal);

  const finished: ImportFilesFinishEntry[] = [];
  const unchanged: ImportFilesResult["entries"] = [];
  const failed: { entryId: number; cause: unknown }[] = [];
  const toPut: Extract<ImportFilesStartResult["entries"][number], { state: "put" }>[] = [];
  for (const slot of started.entries) {
    if (slot.state === "oversize") {
      finished.push({ kind: "oversize", entryId: slot.entryId });
    } else if (slot.state === "unchanged") {
      unchanged.push({ entryId: slot.entryId, state: slot.entryState, reason: slot.reason });
    } else {
      toPut.push(slot);
    }
  }

  const uploaded = new Map<number, number>();
  const reportBytes = (entryId: number, loaded: number) => {
    uploaded.set(entryId, loaded);
    let total = 0;
    for (const value of uploaded.values()) total += value;
    onProgress?.(total);
  };

  let cursor = 0;
  const worker = async () => {
    while (cursor < toPut.length) {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      let slot = toPut[cursor++];
      const part = byId.get(slot.entryId);
      if (!part) continue;
      const hashPromise = sha256File(part.file);
      let putAttempt = 0;
      for (;;) {
        try {
          const [sha256] = await Promise.all([
            hashPromise,
            putFile(slot.put, part.file, signal, undefined, (loaded) =>
              reportBytes(slot.entryId, loaded),
            ),
          ]);
          reportBytes(slot.entryId, part.file.size);
          finished.push({
            kind: "stored",
            entryId: slot.entryId,
            objectKey: slot.objectKey,
            sizeBytes: part.file.size,
            sha256,
            ...(part.changed ? { changedAfterPick: true } : {}),
          });
          break;
        } catch (cause) {
          if (signal?.aborted) throw cause;
          reportBytes(slot.entryId, 0);
          if (putAttempt > 0) {
            failed.push({ entryId: slot.entryId, cause });
            break;
          }
          putAttempt += 1;
          try {
            const refreshed = await startImportSlots(base, [part], signal);
            const next = refreshed.entries[0];
            if (!next) {
              failed.push({ entryId: slot.entryId, cause });
              break;
            }
            if (next.state === "oversize") {
              finished.push({ kind: "oversize", entryId: next.entryId });
              break;
            }
            if (next.state === "unchanged") {
              unchanged.push({
                entryId: next.entryId,
                state: next.entryState,
                reason: next.reason,
              });
              break;
            }
            slot = next;
          } catch (resignCause) {
            if (signal?.aborted) throw resignCause;
            failed.push({ entryId: slot.entryId, cause: resignCause });
            break;
          }
        }
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(PUT_CONCURRENCY, toPut.length) }, () => worker()),
  );
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");

  if (!finished.length && failed.length) {
    return { entries: unchanged, failed };
  }

  let result: ImportFilesResult;
  try {
    result = await request<ImportFilesResult>(`${base}/files`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: finished }),
      signal,
    });
  } catch (error) {
    if (
      attempt === 0 &&
      parts.length === 1 &&
      !signal?.aborted &&
      error instanceof ImportRequestError &&
      error.code !== null &&
      RETRYABLE_FINISH_CODES.has(error.code)
    ) {
      return sendImportFiles(projectId, importId, parts, signal, onProgress, attempt + 1);
    }
    throw error;
  }
  const entries = unchanged.length ? [...result.entries, ...unchanged] : result.entries;
  return failed.length ? { summary: result.summary, entries, failed } : { ...result, entries };
}
export function skipImportFiles(
  projectId: string,
  importId: string,
  input: ImportSkipsInput,
  signal?: AbortSignal,
) {
  return request<ImportSummary>(`${importsPath(projectId, importId)}/skips`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
}
export function markPickedImportFiles(
  projectId: string,
  importId: string,
  input: ImportPickedInput,
  signal?: AbortSignal,
) {
  return request<ImportSummary>(`${importsPath(projectId, importId)}/picked`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
}
export function stopImport(projectId: string, importId: string, signal?: AbortSignal) {
  return request<ImportSummary>(`${importsPath(projectId, importId)}/stop`, {
    method: "POST",
    signal,
  });
}
export function retryImport(projectId: string, importId: string, signal?: AbortSignal) {
  return request<ImportSummary>(`${importsPath(projectId, importId)}/retry`, {
    method: "POST",
    signal,
  });
}
export function acknowledgeImport(projectId: string, importId: string, signal?: AbortSignal) {
  return request<void>(`${importsPath(projectId, importId)}/acknowledge`, {
    method: "POST",
    signal,
  });
}
export function getImportDetail(projectId: string, importId: string, signal?: AbortSignal) {
  return request<ImportDetail>(importsPath(projectId, importId), { method: "GET", signal });
}
export function listOpenImports(signal?: AbortSignal) {
  return request<ImportSummary[]>("/api/imports?open=1", { method: "GET", signal });
}
