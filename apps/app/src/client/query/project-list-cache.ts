import type { ProjectDto as Project, ProjectListItem } from "@meridian/contracts/projects";
import type { QueryClient } from "@tanstack/react-query";

import { projectQueryKeys } from "./project-query-keys";

export function upsertProjectInList(client: QueryClient, project: Project): void {
  client.setQueryData<ProjectListItem[] | null>(projectQueryKeys.list, (prev) => {
    const list = prev ?? [];
    if (list.some((p) => p.id === project.id)) {
      return list.map((entry) => (entry.id === project.id ? { ...entry, ...project } : entry));
    }
    return [{ ...project, role: "owner", documentCount: 0, wordCount: 0 }, ...list];
  });
}

export function removeProjectFromList(client: QueryClient, projectId: string): void {
  client.setQueryData<ProjectListItem[] | null>(projectQueryKeys.list, (prev) =>
    prev ? prev.filter((entry) => entry.id !== projectId) : prev,
  );
}
