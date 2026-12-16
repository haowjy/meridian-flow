import type { AgentPermission } from "@meridian/contracts/agents";
import type { ThreadId } from "@meridian/contracts/runtime";
import { readMcpChangeLog } from "@meridian/contracts/threads";
import type { AgentChain, AgentLink } from "../../../file-policy/index.js";
import type { AgentRevisionStore } from "../../../packages/index.js";
import type { ThreadRepository } from "../../../threads/index.js";

export type { AgentChain, AgentLink };

interface AgentChainDeps {
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding">;
}

export function chainPermission(chain: readonly Pick<AgentLink, "permission">[]): AgentPermission {
  return chain.some((link) => link.permission === "read") ? "read" : "edit";
}

export async function readChainPermission(
  deps: AgentChainDeps,
  threadId: ThreadId,
): Promise<AgentPermission> {
  return chainPermission(await readAgentChain(deps, threadId));
}

export async function readAgentChain(
  deps: AgentChainDeps,
  threadId: ThreadId,
): Promise<AgentChain> {
  const links: AgentLink[] = [];
  const seen = new Set<string>();
  let current: ThreadId | null = threadId;
  while (current !== null) {
    if (seen.has(current)) throw new Error(`Spawn lineage cycles at thread ${current}`);
    seen.add(current);
    const id: ThreadId = current;
    const [thread, binding] = await Promise.all([
      deps.threads.findByIdIncludingDeleted(id),
      deps.agentRevisions.readThreadBinding(id),
    ]);
    if (!thread) throw new Error(`Agent chain thread is missing: ${id}`);
    if (readMcpChangeLog(thread.metadata) !== null) {
      links.push({ threadId: id, permission: "edit" });
      current = thread.parentThreadId as ThreadId | null;
      continue;
    }
    if (!binding) throw new Error(`Agent chain thread has no Agent binding: ${id}`);
    links.push({ threadId: id, permission: binding.configuration.permission });
    current = thread.parentThreadId as ThreadId | null;
  }
  return links;
}
