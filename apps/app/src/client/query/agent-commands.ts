import { t } from "@lingui/core/macro";
import type { CommandKind, CommandRecord } from "@meridian/command-driver";
import type {
  AgentFiles,
  AgentPackageStatus,
  AgentsLevel,
  ImportCommandRequest,
  RevertPackageRequest,
} from "@meridian/contracts/agents";
import type { QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  type CommandDomain,
  useCommandDriver,
  useCommands,
} from "@/client/commands/driver-context";
import { notifyFailure } from "@/components/app/failure-toast";
import { agentFilesKey, invalidateAgentReads } from "./agent-files-cache";
import { whenRead } from "./when-read";

const PATHS = {
  agent_save: "/save",
  agent_save_undo: "/save/undo",
  agent_revert: "/revert",
  agent_revert_undo: "/revert/undo",
  agent_update: "/imports/update",
  agent_update_undo: "/imports/update/undo",
  agent_import: "/imports",
} as const;

export type AgentCommandKind = keyof typeof PATHS;
type Ref = { level: AgentsLevel; folder: string };
type Request = {
  agent_save: Ref;
  agent_save_undo: { saveId: string };
  agent_revert: Pick<RevertPackageRequest, "to" | "paths">;
  agent_revert_undo: { revertCommandId: string };
  agent_update: Ref;
  agent_update_undo: Ref;
  agent_import: Omit<ImportCommandRequest, "level" | "projectId">;
};

type AgentCommandBody<K extends AgentCommandKind> = {
  ref: Ref;
  projectId: string;
  surface: string;
  request: Request[K];
  title?: string;
  editDigest?: string | null;
};

export type AgentCommand<K extends AgentCommandKind = AgentCommandKind> = CommandRecord<
  AgentCommandBody<K>
> & { kind: K };

function isAgentCommand(record: CommandRecord): record is AgentCommand {
  return Object.hasOwn(PATHS, record.kind);
}

export function agentCommandDomain(client: QueryClient): CommandDomain {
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
          kind === "agent_revert_undo"
            ? { ...request }
            : {
                level: ref.level,
                ...((ref.level === "project" || kind === "agent_save") &&
                  projectId && { projectId }),
                ...(kind === "agent_revert" && { folder: ref.folder }),
                ...request,
              },
      }),
      onSettled: (record) => onSettled?.(record),
    };
  }
  return {
    kinds: kinds as Record<string, CommandKind>,
    bind(driver, accountId) {
      const settled = (record: CommandRecord) => {
        if (!isAgentCommand(record)) return;
        const { ref, projectId } = record.body;
        const filters =
          ref.level === "user"
            ? {
                queryKey: ["projects"],
                predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
                  queryKey[2] === "agent-files" && queryKey[3] === accountId,
              }
            : { queryKey: [...agentFilesKey(projectId), accountId] };
        void client.cancelQueries(filters).then(() => {
          if (onSettled !== settled) return;
          const seen = whenRead(client, filters, { cached: true });
          void client.invalidateQueries({ ...filters, refetchType: "all" });
          if (record.state === "done")
            void seen.then(() => driver.observe((item) => item.id === record.id));
        });
        void invalidateAgentReads(client, projectId, accountId, { files: false });
      };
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

const sameRef = (a: Ref, b: Ref) => a.level === b.level && a.folder === b.folder;

export function useAgentCommands(projectId: string, surface: string) {
  const driver = useCommandDriver();
  const records = useAgentCommandRecords(projectId);
  function input<K extends AgentCommandKind>(
    kind: K,
    ref: Ref,
    request: Request[K],
    title?: string,
    editDigest?: string | null,
  ) {
    const lane = `agents:${ref.level}:${ref.level === "user" ? "account" : projectId}:${ref.folder}`;
    return { kind, lanes: [lane], body: { ref, request, projectId, surface, title, editDigest } };
  }
  const report = (detail: unknown) =>
    notifyFailure({ key: "agent-command-journal", title: t`Couldn't save to this device`, detail });
  return {
    record<K extends AgentCommandKind>(kind: K, ref: Ref, match?: (body: Request[K]) => boolean) {
      return records.findLast(
        (r) =>
          r.kind === kind &&
          r.body.surface === surface &&
          sameRef(ref, r.body.ref) &&
          (!match || match(r.body.request as Request[K])),
      ) as AgentCommand<K> | undefined;
    },
    submit<K extends AgentCommandKind>(kind: K, ref: Ref, request: Request[K], title?: string) {
      return driver?.submit(input(kind, ref, request, title)).catch((error) => {
        report(error);
        return undefined;
      });
    },
    save(refs: readonly AgentPackageStatus[]) {
      void driver
        ?.submitMany(
          refs.map(({ level, folder, editDigest }) => {
            const ref = { level, folder };
            return input("agent_save", ref, ref, undefined, editDigest);
          }),
        )
        .catch(report);
    },
    retry: (id: string) => void driver?.retry(id).catch(report),
    dismiss: (id: string) => void driver?.dismiss(id).catch(report),
  };
}

export function projectAgentFiles(files: AgentFiles | null, records: readonly AgentCommand[]) {
  if (!files) return null;
  const overlays = records.filter(
    (r) =>
      (r.state === "sending" || (r.state === "done" && !r.observed)) &&
      (r.kind === "agent_save" || r.kind === "agent_revert" || r.kind === "agent_save_undo"),
  );
  if (!overlays.length) return files;
  return {
    ...files,
    packages: files.packages.map((pkg) => overlays.reduce(projectPackage, pkg)),
  };
}

function projectPackage(pkg: AgentPackageStatus, command: AgentCommand): AgentPackageStatus {
  if (!sameRef(pkg, command.body.ref)) return pkg;
  if (command.kind === "agent_save_undo") {
    const { saveId } = command.body.request as Request["agent_save_undo"];
    if (pkg.undoable?.saveId !== saveId) return pkg;
    return { ...pkg, undoable: null, undoneSaveIds: [...pkg.undoneSaveIds, saveId] };
  }
  const errors = pkg.findings.filter(({ severity }) => severity === "error");
  const paths =
    command.kind === "agent_revert"
      ? (command.body.request as Request["agent_revert"]).paths
      : undefined;
  const changes =
    command.kind === "agent_save"
      ? pkg.changes.filter(({ path }) => errors.some(({ file }) => pkg.folder + file === path))
      : pkg.changes.filter(({ path }) => paths && !paths.includes(path));
  return { ...pkg, changes, state: changes.length || errors.length ? "unsaved" : "saved" };
}
