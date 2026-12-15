import { useEffect, useMemo, useSyncExternalStore } from "react";
import { documentCheckScheduler } from "./check-scheduler";
import { meldRuntime } from "./meld-runtime";
import type { DocumentCheck, DocumentCheckInput, LocalDetector } from "./types";

export {
  formatPreliminaryCheckTurn,
  type PreliminaryCheckParagraph,
  type PreliminaryCheckPromptInput,
  type PreliminaryCheckTurn,
} from "./preliminary-check-prompt";

export type {
  CheckBand,
  CheckBlock,
  DetectorEligibility,
  DetectorState,
  DocumentCheck,
  DocumentCheckInput,
  FlaggedSpan,
  LocalDetector,
  ParagraphCheckResult,
} from "./types";

export function useLocalDetector(): LocalDetector | null {
  const state = useSyncExternalStore(meldRuntime.subscribe, meldRuntime.getSnapshot, () => null);

  return useMemo(() => {
    if (!state) return null;
    return {
      state,
      download: meldRuntime.download,
      cancelDownload: meldRuntime.cancelDownload,
      setEnabled: meldRuntime.setEnabled,
      remove: meldRuntime.remove,
      retry: meldRuntime.retry,
    };
  }, [state]);
}

/** Bound to the one mounted visible editor; viewKey changes on document or Original/Draft switch. */
export function useDocumentCheck(input: DocumentCheckInput): DocumentCheck {
  const detectorState = useSyncExternalStore(
    meldRuntime.subscribe,
    meldRuntime.getSnapshot,
    () => null,
  );

  const check = useSyncExternalStore(
    documentCheckScheduler.subscribe,
    documentCheckScheduler.getSnapshot,
    documentCheckScheduler.getSnapshot,
  );

  const detectorBackend = detectorState?.kind === "installed" ? detectorState.backend : null;
  const detectorActive =
    detectorState?.kind === "installed" &&
    detectorState.enabled &&
    detectorState.runtime !== "unavailable";

  useEffect(() => {
    documentCheckScheduler.update(input, detectorBackend, detectorActive);
  }, [
    input.viewKey,
    input.blocks,
    input.editedBlockId,
    input.visibleBlockIds,
    detectorBackend,
    detectorActive,
  ]);

  useEffect(() => {
    return () => {
      documentCheckScheduler.update(
        { viewKey: null, blocks: [], editedBlockId: null, visibleBlockIds: [] },
        null,
        false,
      );
    };
  }, []);

  return check;
}
