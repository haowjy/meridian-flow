import { t } from "@lingui/core/macro";
import type { UploadIntakeError } from "@meridian/contracts/protocol";

import { fileTooLargeMessage } from "@/lib/upload-limit";

import { UploadRefusedError } from "./direct-upload";
import { errorMessageFromPayload, readResponsePayload } from "./http-client";
import { meridianApiErrorFromPayload } from "./meridian-error";

export const jsonPost = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const UPLOAD_ERRORS: Record<UploadIntakeError["code"], () => Error> = {
  invalid_filename: () => new UploadRefusedError(t`Couldn't upload`, { cause: "invalid_filename" }),
  too_large: () => new UploadRefusedError(fileTooLargeMessage()),
  owner_unavailable: () =>
    new UploadRefusedError(t`Couldn't upload`, { cause: "owner_unavailable" }),
  idempotency_conflict: () =>
    new UploadRefusedError(t`Couldn't upload`, { cause: "idempotency_conflict" }),
  storage_failed: () => new Error(t`The upload to storage failed.`, { cause: "storage_failed" }),
  not_uploaded: () => new Error(t`The upload to storage failed.`, { cause: "not_uploaded" }),
  size_mismatch: () => new Error(t`The upload to storage failed.`, { cause: "size_mismatch" }),
};

export function uploadErrorForCode(code: string): Error | null {
  return Object.hasOwn(UPLOAD_ERRORS, code)
    ? UPLOAD_ERRORS[code as UploadIntakeError["code"]]()
    : null;
}

export async function uploadResponse<T>(request: Promise<Response>): Promise<T> {
  const value = await request.catch((cause: unknown) => {
    // `fetch` rejects with a bare TypeError ("Failed to fetch") when the network is down.
    throw cause instanceof TypeError ? new Error(t`Couldn't reach the server`, { cause }) : cause;
  });
  const payload = await readResponsePayload(value);
  if (!value.ok) {
    const message =
      typeof payload === "object" && payload && "message" in payload ? payload.message : null;
    const mapped = typeof message === "string" ? uploadErrorForCode(message) : null;
    if (mapped) throw mapped;
    throw (
      meridianApiErrorFromPayload(payload, value.status) ??
      new Error(errorMessageFromPayload(payload, value.status))
    );
  }
  return payload as T;
}
