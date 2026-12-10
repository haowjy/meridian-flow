import type { SpacePropertySuggestions } from "@meridian/contracts";

import { getJson } from "./http-client";

export function fetchSpacePropertySuggestions(
  projectId: string,
  signal?: AbortSignal,
): Promise<SpacePropertySuggestions> {
  return getJson<SpacePropertySuggestions>(
    `/api/projects/${encodeURIComponent(projectId)}/properties/suggestions`,
    signal ? { signal } : undefined,
  );
}
