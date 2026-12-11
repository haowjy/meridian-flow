import { t } from "@lingui/core/macro";
import type { UpdateImportResponse } from "@meridian/contracts/agents";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { undoAgentUpdate, updateAgentImport } from "@/client/api/agents-api";
import { invalidateAgentReads, runAgentWrite } from "@/client/query/useAgentFiles";
import type { PackageRef } from "./package-save";

export type PackageUpdateEntry = Extract<
  UpdateImportResponse,
  { ok: true; status: "updated" }
>["packages"][number];

export type PackageUpdateState =
  | { kind: "updating" }
  | { kind: "up-to-date" }
  | { kind: "updated"; packages: PackageUpdateEntry[] }
  | { kind: "failed"; message: string }
  | { kind: "undoing" }
  | { kind: "undone"; packages: string[] };

const states = new Map<string, PackageUpdateState>();
const listeners = new Set<() => void>();
let revision = 0;

function publish() {
  revision++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const keyOf = (projectId: string, { level, folder }: PackageRef) =>
  `${level === "user" ? "" : projectId}|${level}|${folder}`;

async function runUpdate(
  queryClient: QueryClient,
  accountId: string,
  projectId: string,
  ref: PackageRef,
) {
  const key = keyOf(projectId, ref);
  const current = states.get(key);
  if (current?.kind === "updating" || current?.kind === "undoing") return;
  states.set(key, { kind: "updating" });
  publish();
  await runAgentWrite(projectId, async () => {
    let response: Awaited<ReturnType<typeof updateAgentImport>>;
    try {
      response = await updateAgentImport({
        level: ref.level,
        folder: ref.folder,
        ...(ref.level === "project" ? { projectId } : {}),
      });
    } catch {
      states.set(key, { kind: "failed", message: t`Couldn't reach the server. Try again.` });
      publish();
      return;
    }
    if (!response.ok) {
      states.set(key, { kind: "failed", message: response.error.message });
      publish();
      return;
    }
    if (response.status === "up-to-date") {
      states.set(key, { kind: "up-to-date" });
      publish();
      return;
    }
    states.set(key, { kind: "updated", packages: response.packages });
    publish();
    await invalidateAgentReads(queryClient, projectId, accountId);
  });
}

async function runUndo(
  queryClient: QueryClient,
  accountId: string,
  projectId: string,
  ref: PackageRef,
) {
  const key = keyOf(projectId, ref);
  const current = states.get(key);
  if (current?.kind === "updating" || current?.kind === "undoing") return;
  states.set(key, { kind: "undoing" });
  publish();
  await runAgentWrite(projectId, async () => {
    let response: Awaited<ReturnType<typeof undoAgentUpdate>>;
    try {
      response = await undoAgentUpdate({
        level: ref.level,
        folder: ref.folder,
        ...(ref.level === "project" ? { projectId } : {}),
      });
    } catch {
      states.set(key, { kind: "failed", message: t`Couldn't reach the server. Try again.` });
      publish();
      return;
    }
    if (!response.ok) {
      states.set(key, { kind: "failed", message: response.error.message });
      publish();
      return;
    }
    for (const folder of response.packages) {
      const siblingKey = keyOf(projectId, { level: ref.level, folder });
      if (siblingKey !== key) states.delete(siblingKey);
    }
    states.set(key, { kind: "undone", packages: response.packages });
    publish();
    await invalidateAgentReads(queryClient, projectId, accountId);
  });
}

const settled = (state: PackageUpdateState) =>
  state.kind !== "updating" && state.kind !== "undoing";

export function useScopePackageUpdates(projectId: string) {
  useEffect(() => {
    return () => {
      let changed = false;
      for (const [key, state] of states) {
        if (settled(state)) {
          states.delete(key);
          changed = true;
        }
      }
      if (changed) publish();
    };
  }, [projectId]);
}

export function usePackageUpdates(projectId: string) {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  useSyncExternalStore(
    subscribe,
    () => revision,
    () => revision,
  );
  return {
    stateOf: (ref: PackageRef): PackageUpdateState | null =>
      states.get(keyOf(projectId, ref)) ?? null,
    dismiss: (ref: PackageRef) => {
      const key = keyOf(projectId, ref);
      const current = states.get(key);
      if (!current || !settled(current)) return;
      states.delete(key);
      publish();
    },
    update: (ref: PackageRef) => runUpdate(queryClient, accountId, projectId, ref),
    undo: (ref: PackageRef) => runUndo(queryClient, accountId, projectId, ref),
  };
}
