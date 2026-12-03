import type { DocumentProjectionDiagnostics } from "../domain/document-projection-refresher.js";

export const SILENT_DOCUMENT_PROJECTION_DIAGNOSTICS: DocumentProjectionDiagnostics = {
  failed() {},
  payload() {
    return {};
  },
};
