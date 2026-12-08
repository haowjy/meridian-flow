import type { DocumentProperties, SpacePropertySuggestions } from "@meridian/contracts";

import { getJson } from "./http-client";

export function fetchDocumentProperties(
  projectId: string,
  documentId: string,
  signal?: AbortSignal,
): Promise<DocumentProperties> {
  return getJson<DocumentProperties>(
    `/api/projects/${encodeURIComponent(projectId)}/documents/${encodeURIComponent(documentId)}/properties`,
    signal ? { signal } : undefined,
  );
}

export function fetchSpacePropertySuggestions(
  projectId: string,
  signal?: AbortSignal,
): Promise<SpacePropertySuggestions> {
  return getJson<SpacePropertySuggestions>(
    `/api/projects/${encodeURIComponent(projectId)}/properties/suggestions`,
    signal ? { signal } : undefined,
  );
}
