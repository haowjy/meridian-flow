import type { UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import {
  type FileAccess,
  type FileAccessDenied,
  type FileGrant,
  type FileNeed,
  type FileTarget,
  isFileAccessDenied,
  type Principal,
  runWithEditGrants,
} from "../domains/file-policy/index.js";

export { containerTarget, documentTarget } from "./file-targets.js";

function personPrincipal(userId: string): Principal {
  return { accountId: userId as UserId };
}

export function throwFileAccessDenied(denial: Pick<FileAccessDenied, "reason">): never {
  switch (denial.reason) {
    case "not_found":
      throw createError({ statusCode: 404, message: "Document not found" });
    case "agent_read_only":
    case "uploads_read_only":
    case "mount_read_only":
    case "ai_access_denied":
      throw createError({ statusCode: 403, message: denial.reason });
  }
}

export async function requireFileGrant<N extends FileNeed>(
  fileAccess: Pick<FileAccess, "authorize">,
  userId: string,
  target: FileTarget,
  need: N,
): Promise<FileGrant<N>> {
  const grant = await fileAccess.authorize(personPrincipal(userId), target, need);
  if (isFileAccessDenied(grant)) throwFileAccessDenied(grant);
  return grant;
}

export async function withEditGrants<T>(
  fileAccess: Pick<FileAccess, "authorize" | "confirmEdit">,
  grants: readonly FileGrant<"edit" | "command">[],
  operation: () => Promise<T>,
): Promise<T> {
  const result = await runWithEditGrants(fileAccess, grants, operation);
  if (result.ok) return result.value;
  const [denial] = result.refusal.refused;
  if (denial) throwFileAccessDenied(denial);
  throw result.refusal;
}
