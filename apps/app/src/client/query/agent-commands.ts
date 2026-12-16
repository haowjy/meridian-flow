import { t } from "@lingui/core/macro";
import type { CommandKind, CommandRecord } from "@meridian/command-driver";
import type {
  AgentFiles,
  AgentPackageStatus,
  AgentsLevel,
  ImportCommandRequest,
  RevertPackageRequest,
} from "@meridian/contracts/agents";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import {
  type CommandDomain,
  useCommandDriver,
  useCommands,
} from "@/client/commands/driver-context";
import { notifyFailure } from "@/components/app/failure-toast";
import type {
  DocumentSessionRegistryPort,
  RoomAcknowledgement,
} from "@/core/editor/document-session-registry";
import { agentFilesKey, invalidateAgentReads } from "./agent-files-cache";
import { whenRead } from "./when-read";

const PATHS = {
  agent_save: "/save",
  agent_revert: "/revert",
  agent_update: "/imports/update",
  agent_import: "/imports",
  agent_undo: "/undo",
} as const;

export type AgentCommandKind = keyof typeof PATHS;
export type AgentUndoneAction = "save" | "import" | "update" | "discard" | "restore";
type Ref = { level: AgentsLevel; folder: string };
type Request = {
  agent_save: Ref & { path?: string };
  agent_revert: Pick<RevertPackageRequest, "to" | "paths">;
  agent_update: Ref;
  agent_import: Omit<ImportCommandRequest, "level" | "projectId">;
  agent_undo: { commandId: string };
};

export type AgentActionSurface =
  | "sidebar"
  | "package"
  | "manager"
  | "chat"
  | `file:${string}`
  | `changes:${string}`;

type AgentCommandBody<K extends AgentCommandKind> = {
  ref: Ref;
  projectId: string;
  surface: AgentActionSurface;
  request: Request[K];
  title?: string;
  undoes?: AgentUndoneAction;
  rooms?: readonly RoomAcknowledgement[];
};

export type AgentCommand<K extends AgentCommandKind = AgentCommandKind> = CommandRecord<
  AgentCommandBody<K>
> & { kind: K };

function isAgentCommand(record: CommandRecord): record is AgentCommand {
  return Object.hasOwn(PATHS, record.kind);
}

export function agentCommandDomain(
  client: QueryClient,
  registry: DocumentSessionRegistryPort,
): CommandDomain {
  let onSettled: NonNullable<CommandKind["onSettled"]> | undefined;
  const kinds: Record<string, CommandKind<AgentCommandBody<AgentCommandKind>>> = {};
  for (const kind of Object.keys(PATHS) as AgentCommandKind[]) {
    kinds[kind] = {
      version: 1,
      migrate: (body) => body as AgentCommandBody<AgentCommandKind>,
      request: ({ body: { request, ref, projectId } }) => ({
        method: "POST",
        path: `/api/agents${PATHS[kind]}`,
        body:
          kind === "agent_undo"
            ? { originalCommandId: (request as Request["agent_undo"]).commandId }
            : {
                level: ref.level,
                ...((ref.level === "project" || kind === "agent_save") &&
                  projectId && { projectId }),
                ...(kind === "agent_revert" && { folder: ref.folder }),
                ...request,
              },
      }),
      async ready({ body: { projectId, rooms } }, signal) {
        return rooms?.length
          ? registry.whenSentAcknowledged(projectId as ProjectId, rooms, signal)
          : true;
      },
      onSettled: (record) => onSettled?.(record),
      retireEarlier: (record, earlier) =>
        isAgentCommand(earlier) && earlier.lanes[0] === record.lanes[0],
      retain: (record) =>
        record.body.surface !== "chat" && (record.state === "never" || canUndo(record)),
    };
  }
  return {
    kinds: kinds as Record<string, CommandKind>,
    bind(driver, accountId) {
      const pending = new Map<string | null, AgentCommand[]>();
      const settled = (record: CommandRecord) => {
        if (!isAgentCommand(record)) return;
        const needsFlush = pending.size === 0;
        const scope = record.body.ref.level === "user" ? null : record.body.projectId;
        const batch = pending.get(scope);
        if (batch) batch.push(record);
        else pending.set(scope, [record]);
        if (needsFlush) queueMicrotask(flush);
      };
      function flush() {
        if (onSettled !== settled) return;
        const affected = new Set<string>();
        for (const [scope, batch] of pending) {
          const filters =
            scope === null
              ? {
                  queryKey: ["projects"],
                  predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
                    queryKey[2] === "agent-files" && queryKey[3] === accountId,
                }
              : { queryKey: [...agentFilesKey(scope), accountId] };
          const done = new Set(batch.filter(({ state }) => state === "done").map(({ id }) => id));
          void client.cancelQueries(filters).then(() => {
            if (onSettled !== settled) return;
            const seen = whenRead(client, filters);
            void client.invalidateQueries({ ...filters, refetchType: "active" });
            if (done.size) void seen.then(() => driver.observe(({ id }) => done.has(id)));
          });
          for (const { body } of batch) affected.add(body.projectId);
        }
        pending.clear();
        for (const projectId of affected)
          void invalidateAgentReads(client, projectId, accountId, { files: false });
      }
      onSettled = settled;
      return () => {
        onSettled = undefined;
      };
    },
  };
}

export function useAgentCommandRecords(projectId: string) {
  const commands = useCommands();
  return useMemo(
    () =>
      commands.filter(
        (record): record is AgentCommand =>
          isAgentCommand(record) &&
          (record.body.ref.level === "user" || record.body.projectId === projectId),
      ),
    [commands, projectId],
  );
}

export const sameAgentPackage = (a: Ref, b: Ref) => a.level === b.level && a.folder === b.folder;

export function useAgentCommands(
  projectId: string,
  surface: AgentActionSurface,
  documentId?: string,
) {
  const registry = useDocumentSessionRegistry();
  const driver = useCommandDriver();
  const commands = useAgentCommandRecords(projectId);
  const records = useMemo(
    () => commands.filter(({ projectionOnly }) => !projectionOnly),
    [commands],
  );
  function input<K extends AgentCommandKind>(
    kind: K,
    ref: Ref,
    request: Request[K],
    title?: string,
    source = surface,
    undoes?: AgentUndoneAction,
  ) {
    const lane = `agents:${ref.level}:${ref.level === "user" ? "account" : projectId}:${ref.folder}`;
    const rooms =
      documentId && (kind === "agent_save" || kind === "agent_revert")
        ? registry.unacknowledgedRooms(
            projectId as ProjectId,
            (room) => room.kind === "live" && room.documentId === (documentId as DocumentId),
          )
        : undefined;
    return {
      kind,
      lanes: [lane],
      body: { ref, request, projectId, surface: source, title, undoes, rooms },
    };
  }
  const report = (detail: unknown) =>
    notifyFailure({ key: "agent-command-journal", title: t`Couldn't save to this device`, detail });
  return {
    records,
    record<K extends AgentCommandKind>(kind: K, ref: Ref, match?: (body: Request[K]) => boolean) {
      return records.findLast(
        (r) =>
          r.kind === kind &&
          r.body.surface === surface &&
          sameAgentPackage(ref, r.body.ref) &&
          (!match || match(r.body.request as Request[K])),
      ) as AgentCommand<K> | undefined;
    },
    submit<K extends AgentCommandKind>(kind: K, ref: Ref, request: Request[K], title?: string) {
      return driver?.submit(input(kind, ref, request, title)).catch((error) => {
        report(error);
        return undefined;
      });
    },
    undo(record: AgentCommand) {
      const undoes: AgentUndoneAction | undefined =
        record.kind === "agent_save"
          ? "save"
          : record.kind === "agent_import"
            ? "import"
            : record.kind === "agent_update"
              ? "update"
              : record.kind === "agent_revert"
                ? (record as AgentCommand<"agent_revert">).body.request.to === "saved"
                  ? "discard"
                  : "restore"
                : undefined;
      void driver
        ?.submit(
          input(
            "agent_undo",
            record.body.ref,
            { commandId: record.sendId },
            record.body.title,
            record.body.surface,
            undoes,
          ),
        )
        .catch(report);
    },
    saveAll(refs: readonly Ref[]) {
      void driver
        ?.submitMany(
          refs.map(({ level, folder }) => {
            const ref = { level, folder };
            return input("agent_save", ref, ref);
          }),
        )
        .catch(report);
    },
    retry: (id: string) => void driver?.retry(id).catch(report),
    dismiss: (id: string) => void driver?.dismiss(id).catch(report),
  };
}

export function projectAgentFiles(
  files: AgentFiles | null,
  records: readonly AgentCommand[],
  readStartedAt: number,
  edit?: Ref & { path: string; since: number },
) {
  if (!files) return null;
  const overlays = records.filter(
    (r) =>
      (r.state === "sending" ||
        (r.state === "done" && !r.observed && readStartedAt <= (r.settledAt ?? 0))) &&
      (r.kind === "agent_save" ||
        (r.kind === "agent_revert" && (r.body.request as Request["agent_revert"]).to === "saved")),
  );
  if (!overlays.length && !edit) return files;
  return {
    ...files,
    packages: files.packages.map((pkg) => {
      if (!edit || !sameAgentPackage(pkg, edit)) return overlays.reduce(projectPackage, pkg);
      let status = pkg;
      let editApplied = false;
      const applyEdit = () => {
        editApplied = true;
        if (status.changes.some(({ path }) => path === edit.path)) return;
        status = {
          ...status,
          state: "unsaved",
          changes: [...status.changes, { path: edit.path, change: "changed" }],
        };
      };
      for (const command of overlays) {
        if (!editApplied && command.since >= edit.since) applyEdit();
        status = projectPackage(status, command);
      }
      if (!editApplied) applyEdit();
      return status;
    }),
  };
}

function projectPackage(pkg: AgentPackageStatus, command: AgentCommand): AgentPackageStatus {
  if (!sameAgentPackage(pkg, command.body.ref)) return pkg;
  const paths =
    command.kind === "agent_save"
      ? [(command.body.request as Request["agent_save"]).path].filter((path) => path !== undefined)
      : (command.body.request as Request["agent_revert"]).paths;
  const inScope = (path: string) => !paths?.length || paths.includes(path);
  const errors = pkg.findings.filter(({ severity }) => severity === "error");
  const changes = pkg.changes.filter(
    ({ path }) => !inScope(path) || errors.some(({ file }) => pkg.folder + file === path),
  );
  return { ...pkg, changes, state: changes.length || errors.length ? "unsaved" : "saved" };
}

export function canUndo(record: Pick<CommandRecord, "outcome">) {
  return (record.outcome?.result as { undoable?: boolean } | undefined)?.undoable === true;
}
