import { t } from "@lingui/core/macro";
import { type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import { useCallback, useState } from "react";
import {
  useAccountEpochSignal,
  useDocumentSessionRegistry,
} from "@/client/account/account-context";
import { readUpstreamAgentFile } from "@/client/api/agents-api";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { notifyFailure } from "@/components/app/failure-toast";
import { useEntryActions } from "@/features/project/context/entry-drag/entry-actions";
import { makeLevelFile, useAgentFileDocument } from "./agent-file-document";
import { writeFirstText } from "./agent-file-template";

const AGENTS_SCHEMES = ["space", "home"] as const;

export function useTakeUpstreamFile(projectId: string) {
  const accountSignal = useAccountEpochSignal();
  const registry = useDocumentSessionRegistry();
  const entryActions = useEntryActions(projectId);
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const documentOf = useAgentFileDocument(projectId);
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const take = useCallback(
    async ({ level, path }: { level: AgentsLevel; path: string }): Promise<boolean> => {
      const key = `${level}:${path}`;
      setPendingKey(key);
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
          const lease = registry.admit(projectId as ProjectId, documentId as DocumentId);
          const owner = `take-upstream:${documentId}`;
          registry.retain(owner, [lease]);
          try {
            const session = registry.get(lease);
            await session.whenLocalPersistenceSynced();
            session.replaceCodeText(upstream.text, "source");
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
        setPendingKey((current) => (current === key ? null : current));
      }
    },
    [
      accountSignal,
      documentOf,
      entryActions.account,
      entryActions.project,
      projectId,
      registry,
      trees.home.tree,
      trees.space.tree,
    ],
  );

  return {
    take,
    isPending: (level: AgentsLevel, path: string) => pendingKey === `${level}:${path}`,
  };
}
