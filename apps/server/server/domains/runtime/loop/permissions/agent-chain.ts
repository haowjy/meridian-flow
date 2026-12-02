import type { AgentPermission } from "@meridian/contracts/agents";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import type { AgentChain, AgentLineage, AgentLink } from "../../../file-policy/index.js";
import type { AgentRevisionBinding, AgentRevisionStore } from "../../../packages/index.js";
import type { WorkRepository } from "../../../projects/index.js";
import type { ThreadRepository, ThreadWorksRepository } from "../../../threads/index.js";
import { scratchOwnerFor } from "../../../tree/index.js";

export type { AgentChain, AgentLink };

interface AgentChainDeps {
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding">;
  effectiveBinding(thread: Thread, bound: AgentRevisionBinding): Promise<AgentRevisionBinding>;
  threadWorks: Pick<ThreadWorksRepository, "findPrimary">;
  works: Pick<WorkRepository, "findById">;
}

export async function readAgentChain(
  deps: Pick<AgentChainDeps, "threads" | "threadWorks" | "works">,
  lineage: AgentLineage,
): Promise<AgentChain> {
  const chain: AgentLink[] = [];
  for (const { threadId: id, permission } of lineage) {
    const primary = await deps.threadWorks.findPrimary(id);
    if (!primary) throw new Error(`Agent chain thread has no primary Work: ${id}`);
    const [thread, work] = await Promise.all([
      deps.threads.findByIdIncludingDeleted(id),
      deps.works.findById(primary.workId),
    ]);
    if (!thread || !work) throw new Error("Scratch owner is unavailable");
    chain.push({
      threadId: id,
      permission,
      threadWorkId: primary.workId,
      scratchOwner: scratchOwnerFor(thread, work),
    });
  }
  return chain;
}

export function chainPermission(chain: readonly Pick<AgentLink, "permission">[]): AgentPermission {
  return chain.some((link) => link.permission === "read") ? "read" : "edit";
}

export async function readChainPermission(
  deps: Pick<AgentChainDeps, "threads" | "agentRevisions" | "effectiveBinding">,
  threadId: ThreadId,
): Promise<AgentPermission> {
  return chainPermission(await readLineage(deps, threadId));
}

export async function readLineage(
  deps: Pick<AgentChainDeps, "threads" | "agentRevisions" | "effectiveBinding">,
  threadId: ThreadId,
  own?: { parentThreadId: string | null; permission: AgentPermission },
): Promise<AgentLineage> {
  const links: Array<AgentLineage[number]> = own ? [{ threadId, permission: own.permission }] : [];
  const seen = new Set(links.map((link) => link.threadId));
  let current = own ? (own.parentThreadId as ThreadId | null) : threadId;
  while (current !== null) {
    if (seen.has(current)) throw new Error(`Spawn lineage cycles at thread ${current}`);
    seen.add(current);
    const id: ThreadId = current;
    const [thread, binding] = await Promise.all([
      deps.threads.findByIdIncludingDeleted(id),
      deps.agentRevisions.readThreadBinding(id),
    ]);
    if (!thread) throw new Error(`Agent chain thread is missing: ${id}`);
    if (!binding) throw new Error(`Agent chain thread has no Agent binding: ${id}`);
    const effective = await deps.effectiveBinding(thread, binding);
    links.push({ threadId: id, permission: effective.configuration.permission });
    current = thread.parentThreadId as ThreadId | null;
  }
  return links;
}
