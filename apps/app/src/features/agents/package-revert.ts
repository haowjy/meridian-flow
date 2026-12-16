import { plural, t } from "@lingui/core/macro";
import type { RevertPackageRequest, UndoRevertRequest } from "@meridian/contracts/agents";
import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import { revertAgentPackage, undoAgentRevert } from "@/client/api/agents-api";
import { agentFilesKey, runAgentWrite } from "@/client/query/useAgentFiles";
import { invalidateAfterWrite } from "@/client/query/when-read";
import { dismissFailure, notifyFailure, notifyNotice } from "@/components/app/failure-toast";
import type { PackageRef } from "./package-save";

const pending = new Set<string>();
const listeners = new Set<() => void>();
let revision = 0;
const snapshot = () => revision;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setPending(key: string, active: boolean) {
  if (active) pending.add(key);
  else pending.delete(key);
  revision++;
  for (const listener of listeners) listener();
}

export function usePackageReverts(projectId: string) {
  const accountId = useAccountId();
  const signal = useAccountEpochSignal();
  const queryClient = useQueryClient();
  useSyncExternalStore(subscribe, snapshot, snapshot);
  const keyOf = (pkg: PackageRef) =>
    JSON.stringify([accountId, pkg.level, pkg.level === "project" ? projectId : null, pkg.folder]);

  async function send(
    pkg: PackageRef,
    request: RevertPackageRequest | UndoRevertRequest,
  ): Promise<void> {
    const key = keyOf(pkg);
    if (pending.has(key) || signal.aborted) return;
    const noticeKey = `package-revert:${key}`;
    dismissFailure(noticeKey);
    setPending(key, true);
    const reportKept = (count: number) =>
      plural(count, { one: "# file kept", other: "# files kept" });
    try {
      await runAgentWrite(projectId, async () => {
        const refresh = () =>
          invalidateAfterWrite(queryClient, { queryKey: [...agentFilesKey(projectId), accountId] });
        if ("revertCommandId" in request) {
          const { kept } = await undoAgentRevert(request, signal);
          await refresh();
          if (signal.aborted) return;
          notifyNotice({
            key: noticeKey,
            title: kept.length ? reportKept(kept.length) : t`Undone`,
          });
        } else {
          const { reverted, undoable } = await revertAgentPackage(request, signal);
          await refresh();
          if (signal.aborted) return;
          const kept = reverted.filter((file) => file.outcome === "kept").length;
          const title = kept
            ? reportKept(kept)
            : !reverted.length
              ? t`No changes`
              : request.to === "saved"
                ? t`Changes discarded`
                : t`Upstream version taken`;
          notifyNotice({
            key: noticeKey,
            title,
            durationMs: undoable ? Number.POSITIVE_INFINITY : undefined,
            action: undoable
              ? {
                  label: t`Undo`,
                  run: () =>
                    send(pkg, {
                      commandId: crypto.randomUUID(),
                      revertCommandId: request.commandId,
                    }),
                }
              : undefined,
          });
        }
      });
    } catch (detail) {
      if (signal.aborted) return;
      notifyFailure({
        key: noticeKey,
        title:
          "revertCommandId" in request
            ? t`Couldn't undo`
            : request.to === "saved"
              ? t`Couldn't discard`
              : t`Couldn't take upstream's version`,
        detail,
        action: { label: t`Retry`, run: () => send(pkg, request) },
      });
    } finally {
      setPending(key, false);
    }
  }

  return {
    isPending: (pkg: PackageRef) => pending.has(keyOf(pkg)),
    revert: (pkg: PackageRef, to: RevertPackageRequest["to"], paths?: string[]) =>
      send(pkg, {
        level: pkg.level,
        folder: pkg.folder,
        projectId: pkg.level === "project" ? projectId : undefined,
        commandId: crypto.randomUUID(),
        to,
        paths,
      }),
  };
}
