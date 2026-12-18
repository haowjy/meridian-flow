import type { Filetype } from "./filetype.js";
import type { ProjectContextTreeScheme } from "./http-types.js";

export interface ResolvedDocumentLink {
  rootThreadId?: string | null;
  chatThreadId?: string | null;
  documentId: string;
  title: string;
  scheme: ProjectContextTreeScheme;
  path: string;
  uri: string;
  filetype?: Filetype;
  unmounted?: { id: string; title: string };
  workId: string | null;
  file?: { fileType: string; mimeType: string | null; sizeBytes: number | null };
}
