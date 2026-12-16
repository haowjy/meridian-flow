import { t } from "@lingui/core/macro";
import type { AgentPackageStatus, AgentsLevel, SaveOutcome } from "@meridian/contracts/agents";
import { notifyManager, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { saveAgentPackages, undoAgentSave } from "@/client/api/agents-api";
import {
  agentFilesKey,
  invalidateAgentReads,
  latestAgentFiles,
  runAgentWrite,
} from "@/client/query/useAgentFiles";

export type PackageRef = { level: AgentsLevel; folder: string };

export type PackageWord =
  | { kind: "saving" }
  | { kind: "answered"; outcome: SaveOutcome }
  | { kind: "undone" }
  | { kind: "unreached" };

type Entry = {
  word: PackageWord;
  basis: string | null;
  ref: PackageRef;
};

export function packageFolderOf(path: string): string {
  const [dir, name, ...rest] = path.split("/");
  return dir === "packages" && name && rest.length > 0 ? `packages/${name}/` : "";
}

export function packageLabel({ level, folder }: PackageRef): string {
  if (folder) return importName(folder);
  return level === "project" ? t`Custom (This Space)` : t`Custom (All my Spaces)`;
}

export const importName = (folder: string) => folder.replace(/^packages\//, "").replace(/\/$/, "");

export type PackageImportInfo = NonNullable<AgentPackageStatus["import"]>;

export function packageImportOf(status: AgentPackageStatus | undefined): PackageImportInfo | null {
  return status?.import ?? null;
}

export function packageTitleOf(
  pkg: PackageRef | AgentPackageStatus,
  status?: AgentPackageStatus,
): string {
  const resolved = status ?? ("state" in pkg ? pkg : undefined);
  const title = packageImportOf(resolved)?.title?.trim();
  if (title) return title;
  if (pkg.folder) return importName(pkg.folder);
  return pkg.level === "project" ? t`Custom (This Space)` : t`Custom (All my Spaces)`;
}

export const statusOf = (
  packages: readonly AgentPackageStatus[] | undefined,
  { level, folder }: PackageRef,
) => packages?.find((item) => item.level === level && item.folder === folder);

const signature = (status: AgentPackageStatus | undefined) =>
  status ? JSON.stringify([status.editDigest, status.saveId]) : "missing";

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let revision = 0;

function publish() {
  revision++;
  for (const listener of listeners) listener();
}

const publishWithRead = (change: () => void) =>
  new Promise<void>((resolve) =>
    notifyManager.schedule(() => {
      change();
      publish();
      resolve();
    }),
  );

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const keyOf = (projectId: string, { level, folder }: PackageRef) =>
  `${level === "user" ? "" : projectId}|${level}|${folder}`;

function set(projectId: string, entry: Entry) {
  entries.set(keyOf(projectId, entry.ref), entry);
}

function heldWord(entry: Entry, status: AgentPackageStatus | undefined): PackageWord | null {
  const { word, basis } = entry;
  if (!status) return word;
  const unchanged = signature(status) === basis;
  switch (word.kind) {
    case "saving":
      return word;
    case "answered":
      return basis === null || unchanged ? word : null;
    case "undone":
      return basis === null || (unchanged && status.state !== "saved") ? word : null;
    case "unreached":
      return unchanged ? word : null;
  }
}

async function save(
  queryClient: QueryClient,
  accountId: string,
  projectId: string,
  statuses: readonly AgentPackageStatus[],
) {
  const pending = new Map<string, Entry>();
  for (const status of statuses) {
    const ref = { level: status.level, folder: status.folder };
    const key = keyOf(projectId, ref);
    if (entries.get(key)?.word.kind === "saving") continue;
    const entry: Entry = { word: { kind: "saving" }, basis: signature(status), ref };
    pending.set(key, entry);
    set(projectId, entry);
  }
  if (pending.size === 0) return;
  publish();
  await runAgentWrite(projectId, async () => {
    const answered = new Map<string, Entry>();
    let reached = false;
    let changed = false;
    try {
      const outcomes = await saveAgentPackages(
        projectId,
        [...pending.values()].map(({ ref }) => ref),
      );
      reached = true;
      for (const outcome of outcomes) {
        if (outcome.outcome !== "unchanged") changed = true;
        const key = keyOf(projectId, outcome);
        const request = pending.get(key);
        if (!request || entries.get(key) !== request) continue;
        const entry: Entry = {
          ref: outcome,
          basis: null,
          word: { kind: "answered", outcome },
        };
        answered.set(key, entry);
        set(projectId, entry);
      }
      for (const [key, entry] of pending) if (entries.get(key) === entry) entries.delete(key);
    } catch {
      for (const [key, entry] of pending) {
        if (entries.get(key) === entry) set(projectId, { ...entry, word: { kind: "unreached" } });
      }
    }
    publish();
    if (!reached || changed) {
      await invalidateAgentReads(queryClient, projectId, accountId, { upstream: false });
    }
    const after = latestAgentFiles(queryClient, projectId)?.packages;
    await publishWithRead(() => {
      for (const [key, entry] of answered) {
        if (entries.get(key) === entry) {
          set(projectId, { ...entry, basis: signature(statusOf(after, entry.ref)) });
        }
      }
    });
  });
}

const undoStates = new Map<string, "failed" | "pending">();

async function undo(
  queryClient: QueryClient,
  accountId: string,
  projectId: string,
  ref: PackageRef,
  saveId: string,
) {
  const key = keyOf(projectId, ref);
  const held = entries.get(key);
  const holds = held?.word.kind === "answered" && held.word.outcome.saveId === saveId ? held : null;
  const mark = (state: "failed" | "pending") => {
    undoStates.set(saveId, state);
    publish();
  };
  mark("pending");
  await runAgentWrite(projectId, async () => {
    try {
      const { undone } = await undoAgentSave(projectId, ref.level, saveId);
      if (undone) {
        set(projectId, { ref, basis: null, word: { kind: "undone" } });
      } else if (holds && entries.get(key) === holds) {
        entries.delete(key);
      }
      await invalidateAgentReads(queryClient, projectId, accountId, { upstream: false });
      if (undone && entries.get(key)?.word.kind === "undone") {
        const after = statusOf(latestAgentFiles(queryClient, projectId)?.packages, ref);
        await publishWithRead(() =>
          set(projectId, {
            ref,
            basis: signature(after),
            word: { kind: "undone" },
          }),
        );
      }
      undoStates.delete(saveId);
      publish();
    } catch {
      mark("failed");
    }
  });
}

function pruneExpired(projectId: string, packages: readonly AgentPackageStatus[] | undefined) {
  if (!packages) return;
  const prefix = `${projectId}|project|`;
  let changed = false;
  for (const [key, entry] of entries) {
    if (entry.ref.level === "project" && !key.startsWith(prefix)) continue;
    if (!heldWord(entry, statusOf(packages, entry.ref))) {
      entries.delete(key);
      changed = true;
    }
  }
  if (changed) publish();
}

export function usePackageSaves(projectId: string) {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  useSyncExternalStore(
    subscribe,
    () => revision,
    () => revision,
  );
  useEffect(() => {
    if (!projectId) return;
    const key = agentFilesKey(projectId);
    const prune = () => pruneExpired(projectId, latestAgentFiles(queryClient, projectId)?.packages);
    prune();
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        event.query.queryKey[0] === key[0] &&
        event.query.queryKey[1] === key[1] &&
        event.query.queryKey[2] === key[2]
      ) {
        prune();
      }
    });
  }, [projectId, queryClient]);
  return {
    wordOf: (ref: PackageRef, status: AgentPackageStatus | undefined) => {
      const entry = entries.get(keyOf(projectId, ref));
      return entry ? heldWord(entry, status) : null;
    },
    save: (statuses: readonly AgentPackageStatus[]) =>
      save(queryClient, accountId, projectId, statuses),
    undo: (ref: PackageRef, saveId: string) => undo(queryClient, accountId, projectId, ref, saveId),
    undoOf: (saveId: string) => undoStates.get(saveId),
  };
}
