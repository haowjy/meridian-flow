import { useContext, useMemo } from "react";
import type { OpenDocument } from "@/client/stores";
import { agentFileOf, useCompareReference } from "@/features/agents/agent-compare";
import type { CompareMode } from "@/features/draft-review/review-mode";
import { useOptionalPanePlace } from "./pane-place";
import { MainReviewAddressContext } from "./use-review-mode";

/** The main pane's `?compare=` mode, for an Agent file only; the side pane has no address. */
export function useHostCompareMode(
  projectId: string,
  document: OpenDocument | null,
  showing: boolean,
): CompareMode | null {
  const place = useOptionalPanePlace();
  const address = useContext(MainReviewAddressContext);
  const documentId = showing ? (document?.documentId ?? null) : null;
  const file = agentFileOf(document);
  const addressed =
    place === "main" &&
    address?.compare &&
    address.controls &&
    documentId &&
    address.documentId === documentId &&
    file
      ? address
      : null;
  const base = addressed?.compare ?? null;
  const { reference, label } = useCompareReference(projectId, addressed ? file : null, base);
  const controls = addressed?.controls;
  const changeId = addressed?.changeId ?? null;
  return useMemo(
    () =>
      documentId && base && controls
        ? {
            projectId,
            documentId,
            base,
            label,
            reference,
            changeId,
            close: controls.close,
            focus: controls.focus,
          }
        : null,
    [projectId, documentId, base, label, reference, changeId, controls],
  );
}
