import {
  API_THREADS_PATH,
  apiProjectThreadByRefPath,
  listThreadsResponseSchema,
} from "@meridian/contracts/protocol";
import { parseThreadRef, threadSchema } from "@meridian/contracts/threads";
import { CliError } from "../../core/cli-error";
import type { OptionSpec } from "../../core/command";
import type { Session } from "../../core/session";
import { jsonResponse } from "../../core/session";
import { resolveProjectId } from "../project/resolve";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export const THREAD_TARGET_OPTIONS: Record<string, OptionSpec> = {
  project: {
    type: "string",
    description: "Project for a cN/pN ref (default: the default project)",
  },
};

export async function resolveThreadId(
  session: Session,
  raw: string,
  project?: string,
): Promise<string> {
  const embedded = raw.match(UUID)?.[0];
  if (embedded) return embedded.toLowerCase();
  if (parseThreadRef(raw)) {
    const projectId = await resolveProjectId(session, project);
    return (await threadAtRef(session, projectId, raw)).id;
  }
  const { threads } = await session.request("GET", API_THREADS_PATH, undefined, {
    decode: jsonResponse(listThreadsResponseSchema),
  });
  const matches = threads.filter((thread) => thread.id.startsWith(raw.toLowerCase()));
  if (matches.length === 1) return (matches[0] as { id: string }).id;
  if (matches.length === 0) {
    throw new CliError("not_found", `No thread matches "${raw}"`, {
      hint: "Run `./mf thread list` to see thread ids.",
    });
  }
  throw new CliError("usage", `"${raw}" matches ${matches.length} threads`, {
    details: matches
      .slice(0, 10)
      .map((thread) => ({ id: thread.id, ref: thread.ref, title: thread.title })),
    hint: "Use a longer prefix or the full id.",
  });
}

export async function threadAtRef(session: Session, projectId: string, ref: string) {
  try {
    return await session.request("GET", apiProjectThreadByRefPath(projectId, ref), undefined, {
      decode: jsonResponse(threadSchema),
    });
  } catch (error) {
    if (error instanceof CliError && error.code === "not_found") {
      throw new CliError("not_found", `No live thread ${ref} in project ${projectId}`, {
        hint: "Refs are per project: pass --project <id>, or use the thread id (`./mf thread list`).",
      });
    }
    throw error;
  }
}
