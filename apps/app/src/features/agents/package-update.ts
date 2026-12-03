import { t } from "@lingui/core/macro";
import type { AgentPackageStatus, UpdateImportResponse } from "@meridian/contracts/agents";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { undoAgentUpdate, updateAgentImport } from "@/client/api/agents-api";
import { invalidateAgentReads, latestAgentFiles } from "@/client/query/useAgentFiles";
import { type PackageRef, statusOf } from "./package-save";

export type PackageUpdateEntry = Extract<
  UpdateImportResponse,
  { ok: true; status: "updated" }
>["packages"][number];

export type PackageUpdateState =
  | { kind: "updating" }
  | { kind: "up-to-date" }
  | { kind: "updated"; packages: PackageUpdateEntry[]; basis: string }
  | { kind: "failed"; message: string }
  | { kind: "undoing" }
  | { kind: "undone"; packages: string[] }
  | { kind: "undo-failed"; message: string };

const signature = (status: AgentPackageStatus | undefined) =>
  JSON.stringify([status?.editDigest, status?.import?.commit, status?.saveId]);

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
  try {
    const response = await updateAgentImport({
      level: ref.level,
      folder: ref.folder,
      ...(ref.level === "project" ? { projectId } : {}),
    });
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
    await invalidateAgentReads(queryClient, projectId, accountId);
    const status = statusOf(latestAgentFiles(queryClient, projectId)?.packages, ref);
    states.set(key, { kind: "updated", packages: response.packages, basis: signature(status) });
    publish();
  } catch {
    states.set(key, { kind: "failed", message: t`Couldn't reach the server. Try again.` });
    publish();
  }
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
  try {
    const response = await undoAgentUpdate({
      level: ref.level,
      folder: ref.folder,
      ...(ref.level === "project" ? { projectId } : {}),
    });
    if (!response.ok) {
      states.set(key, { kind: "undo-failed", message: response.error.message });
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
  } catch {
    states.set(key, { kind: "undo-failed", message: t`Couldn't reach the server. Try again.` });
    publish();
  }
}

export function usePackageUpdates(projectId: string) {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  const seen = useSyncExternalStore(
    subscribe,
    () => revision,
    () => revision,
  );
  return {
    revision: seen,
    stateOf: (
      ref: PackageRef,
      status: AgentPackageStatus | undefined,
    ): PackageUpdateState | null => {
      const state = states.get(keyOf(projectId, ref));
      if (state?.kind === "updated" && state.basis !== signature(status)) return null;
      return state ?? null;
    },
    update: (ref: PackageRef) => runUpdate(queryClient, accountId, projectId, ref),
    undo: (ref: PackageRef) => runUndo(queryClient, accountId, projectId, ref),
  };
}
