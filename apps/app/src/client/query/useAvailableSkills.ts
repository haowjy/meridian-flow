import type { AgentSelection } from "@meridian/contracts/agents";
import type { ThreadAvailableSkill } from "@meridian/contracts/protocol";
import { useQuery } from "@tanstack/react-query";

import { listSelectionAvailableSkills, listThreadAvailableSkills } from "@/client/api/threads-api";
import { useIsThreadPendingCreation } from "@/client/stores";

import { type ListQueryStatus, unwrapListQuery } from "./list-query";
export const availableSkillsKey = ["available-skills"] as const;

export type AvailableSkillsStatus = ListQueryStatus<ThreadAvailableSkill> & {
  skills: ThreadAvailableSkill[] | null;
};

export function useThreadAvailableSkills(threadId: string | null): AvailableSkillsStatus {
  const isPendingCreation = useIsThreadPendingCreation(threadId);
  const enabled = Boolean(threadId) && !isPendingCreation;
  const result = unwrapListQuery(
    useQuery({
      queryKey: [...availableSkillsKey, "thread", threadId],
      queryFn: async ({ signal }) =>
        (await listThreadAvailableSkills(threadId as string, signal)).skills,
      staleTime: 5 * 60_000,
      enabled,
    }),
  );
  if (!enabled) {
    return { ...result, data: null, status: "disabled", skills: null };
  }
  return { ...result, skills: result.data };
}

export function useSelectionAvailableSkills(
  selection: AgentSelection | boolean | null,
  projectId?: string | null,
): AvailableSkillsStatus {
  const enabled = Boolean(selection);
  const result = unwrapListQuery(
    useQuery({
      queryKey: [...availableSkillsKey, "project", projectId ?? null],
      queryFn: async ({ signal }) =>
        (await listSelectionAvailableSkills({ projectId }, signal)).skills,
      staleTime: 5 * 60_000,
      enabled,
    }),
  );
  if (!enabled) {
    return { ...result, data: null, status: "disabled", skills: null };
  }
  return { ...result, skills: result.data };
}
