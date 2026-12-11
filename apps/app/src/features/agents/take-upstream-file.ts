import { t } from "@lingui/core/macro";
import { type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  useAccountEpochSignal,
  useAccountId,
  useDocumentSessionRegistry,
} from "@/client/account/account-context";
import { readUpstreamAgentFile } from "@/client/api/agents-api";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { notifyFailure } from "@/components/app/failure-toast";
import { useEntryActions } from "@/features/project/context/entry-drag/entry-actions";
import { makeLevelFile, useAgentFileDocument } from "./agent-file-document";
import { writeFirstText } from "./agent-file-template";

let pendingKeys = new Set<string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = () => pendingKeys;

function setPending(key: string, pending: boolean) {
  const next = new Set(pendingKeys);
  if (pending) next.add(key);
  else next.delete(key);
  pendingKeys = next;
  for (const listener of listeners) listener();
}

const AGENTS_SCHEMES = ["space", "home"] as const;

export function useTakeUpstreamFile(projectId: string) {
  const accountSignal = useAccountEpochSignal();
  const accountId = useAccountId();
  const registry = useDocumentSessionRegistry();
  const entryActions = useEntryActions(projectId);
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const documentOf = useAgentFileDocument(projectId);
  const pending = useSyncExternalStore(subscribe, snapshot, snapshot);
  const keyOf = useCallback(
    (level: AgentsLevel, path: string) =>
      JSON.stringify([accountId, level, level === "project" ? projectId : null, path]),
    [accountId, projectId],
  );

  const take = useCallback(
    async ({ level, path }: { level: AgentsLevel; path: string }): Promise<boolean> => {
      const key = keyOf(level, path);
      if (pendingKeys.has(key)) return false;
      setPending(key, true);
      try {
        const upstream = await readUpstreamAgentFile(accountSignal, {
          level,
          path,
          ...(level === "project" ? { projectId } : {}),
        });
        if (upstream.text === null) {
          notifyFailure({
            key: "agent-take-upstream",
            title: t`Upstream file isn't available`,
          });
          return false;
        }
        const documentId = documentOf(level, path);
        if (documentId) {
          await registry.ensureReady();
          const lease = registry.admit(projectId as ProjectId, documentId as DocumentId);
          const owner = `take-upstream:${documentId}`;
          registry.retain(owner, [lease]);
          try {
            const session = registry.get(lease);
            await session.replaceCodeText(upstream.text);
          } finally {
            registry.release(owner);
          }
          return true;
        }

        const tree = level === "user" ? trees.home.tree : trees.space.tree;
        if (!tree) {
          notifyFailure({
            key: "agent-take-upstream",
            title: t`Couldn't restore file`,
          });
          return false;
        }
        const parts = path.split("/").filter(Boolean);
        const leaf = parts.pop();
        if (!leaf) return false;
        const list = level === "user" ? entryActions.account : entryActions.project;
        const rootPath = `/${agentsRootOf(level).path}`;
        const made = makeLevelFile(list, tree, rootPath, { folders: parts, leaf });
        await writeFirstText(registry, projectId, made.node, upstream.text);
        return true;
      } catch (detail) {
        notifyFailure({
          key: "agent-take-upstream",
          title: t`Couldn't take upstream's version`,
          detail,
        });
        return false;
      } finally {
        setPending(key, false);
      }
    },
    [
      accountSignal,
      documentOf,
      entryActions.account,
      entryActions.project,
      keyOf,
      projectId,
      registry,
      trees.home.tree,
      trees.space.tree,
    ],
  );

  return useMemo(
    () => ({
      take,
      isPending: (level: AgentsLevel, path: string) => pending.has(keyOf(level, path)),
    }),
    [take, pending, keyOf],
  );
}
