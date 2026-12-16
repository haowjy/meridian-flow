import type { CommandId } from "@meridian/contracts";
import { type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { type H3Event, setResponseStatus } from "nitro/h3";
import {
  type AgentCommand,
  type PackageAction,
  publicPackageAction,
  type StoredPackageAction,
} from "../domains/packages/index.js";
import { requireSpaceRole } from "../domains/projects/index.js";
import { CommandConflictError } from "../shared/commands/command-record.js";
import { confirmScopedEdits } from "../shared/edit-confirmation.js";
import type { requireAppUser } from "./auth-gate.js";
import { throwCommandConflict } from "./command-route.js";
import { containerTarget, requireFileGrant, withEditGrants } from "./file-access-http.js";

export async function withAgentImportEdit<T>(
  { app, user }: Awaited<ReturnType<typeof requireAppUser>>,
  { level, projectId }: { level: AgentsLevel; projectId?: string },
  action: () => Promise<T>,
): Promise<T> {
  if (projectId)
    await requireSpaceRole(
      { projects: app.projectRepo },
      projectId,
      user.userId,
      level === "project" ? "edit" : "read",
    );
  const target = await containerTarget(app.workRepo, {
    projectId: projectId ?? "",
    userId: user.userId,
    ...agentsRootOf(level),
    workId: null,
  });
  const grant = await requireFileGrant(app.fileAccess, user.userId, target, "edit");
  return withEditGrants(app.fileAccess, [grant], action);
}

export async function runAgentPackageCommand<R>(
  event: H3Event,
  auth: Awaited<ReturnType<typeof requireAppUser>>,
  kind: AgentCommand["kind"],
  commandId: CommandId,
  body: AgentCommand["scope"],
  plan: Parameters<typeof auth.app.agentCommands<R>>[1],
  outcomeOf?: (result: R) => "done" | "refused",
  publicResult: (result: R) => unknown = (result) => result,
) {
  try {
    const answer = await withAgentImportEdit(auth, body, () =>
      auth.app.agentCommands(
        { accountId: auth.user.userId, commandId, kind, scope: body, body },
        (write) =>
          plan((effect) =>
            write(async () => {
              await confirmScopedEdits();
              return effect();
            }),
          ),
        outcomeOf,
      ),
    );
    if (outcomeOf?.(answer) === "refused") setResponseStatus(event, 422);
    return serializeTransport(publicResult(answer));
  } catch (cause) {
    if (cause instanceof CommandConflictError) return throwCommandConflict();
    throw cause;
  }
}

export function runAgentPackageAction<R extends object>(
  event: H3Event,
  auth: Awaited<ReturnType<typeof requireAppUser>>,
  kind: AgentCommand["kind"],
  commandId: CommandId,
  body: AgentCommand["scope"],
  plan: (
    write: <S extends PackageAction<R> | undefined>(effect: () => Promise<S>) => Promise<S>,
  ) => Promise<PackageAction<R>>,
  outcomeOf?: (response: R) => "done" | "refused",
) {
  const scope = { level: body.level, projectId: body.projectId };
  return runAgentPackageCommand<StoredPackageAction<R>>(
    event,
    auth,
    kind,
    commandId,
    body,
    async (write) => {
      let settled: StoredPackageAction<R> | undefined;
      const action = await plan(async (effect) => {
        settled = await write(async () => {
          const result = await effect();
          return result === undefined ? undefined : { ...result, scope };
        });
        return settled as Awaited<ReturnType<typeof effect>>;
      });
      return settled ?? { ...action, scope };
    },
    (action) => outcomeOf?.(action.response) ?? "done",
    publicPackageAction,
  );
}
