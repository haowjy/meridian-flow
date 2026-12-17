import { t } from "@lingui/core/macro";
import { type AgentsLevel, agentsLocationOf } from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";
import { useMemo } from "react";
import { useSavedAgentFile, useUpstreamAgentFile } from "@/client/query/useAgentFiles";
import type { OpenDocument } from "@/client/stores";
import type { CompareReference } from "@/features/draft-review/review-mode";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import type { CompareBase } from "@/features/project/routing/project-address";
import { useAgentFileDocument } from "./agent-file-document";
import { closeAgentsManager } from "./agents-manager-store";

export type AgentFileRef = { level: AgentsLevel; path: string };

export function agentFileOf(document: OpenDocument | null): AgentFileRef | null {
  if (document?.kind !== "tracked") return null;
  return agentsLocationOf(sourceAddress(document.scheme, document.path));
}

/** The text a compared Agent file is shown against, and the name of its column. */
export function useCompareReference(
  projectId: string,
  file: AgentFileRef | null,
  base: CompareBase | null,
): { reference: CompareReference; label: string } {
  const saved = useSavedAgentFile(base === "saved" && file ? { projectId, ...file } : null);
  const upstream = useUpstreamAgentFile(
    base === "original" && file ? { projectId, ...file } : null,
  );
  const query = base === "saved" ? saved : upstream;
  const text = base === "saved" ? saved.data : upstream.data?.text;
  const status = query.isError
    ? "error"
    : text === undefined
      ? "loading"
      : text === null
        ? "missing"
        : "ready";
  const reference = useMemo<CompareReference>(
    () =>
      status === "ready"
        ? { status, text: text as string }
        : status === "loading"
          ? { status }
          : { status: "failed", missing: status === "missing" },
    [status, text],
  );
  const version =
    upstream.data?.version ?? (upstream.data?.commit ? upstream.data.commit.slice(0, 7) : null);
  const label = base === "saved" ? t`Saved` : version ? t`Original (${version})` : t`Original`;
  return { reference, label };
}

/** Closes the Agents manager and opens an Agent file in the main pane, compared with its original
 * or its last Save when a base is given. */
export function useShowAgentFile(projectId: string) {
  const documentOf = useAgentFileDocument(projectId);
  const open = useOpenInEditor(projectId);
  return (level: AgentsLevel, path: string, compare?: CompareBase) => {
    const documentId = documentOf(level, path);
    if (!documentId) return;
    closeAgentsManager(projectId);
    void open({ documentId, ...(compare ? { compare, to: "main" } : { focus: true }) });
  };
}
