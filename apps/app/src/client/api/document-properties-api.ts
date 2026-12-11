import type { SpaceProperties } from "@meridian/contracts";

import { getJson } from "./http-client";

export function fetchSpaceProperties(
  projectId: string,
  signal?: AbortSignal,
): Promise<SpaceProperties> {
  return getJson<SpaceProperties>(
    `/api/projects/${encodeURIComponent(projectId)}/properties`,
    signal ? { signal } : undefined,
  );
}
