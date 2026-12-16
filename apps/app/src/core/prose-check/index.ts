import { useMemo, useSyncExternalStore } from "react";
import { documentCheckScheduler } from "./check-scheduler";
import { meldRuntime } from "./meld-runtime";
import type { DocumentCheckSource, LocalDetector } from "./types";

export {
  downloadProgress,
  MELD_DOWNLOAD_MB,
  MELD_MIN_FREE_GB,
  MELD_MODEL_SPEC,
  toMegabytes,
} from "./model-spec";
export {
  formatPreliminaryCheckTurn,
  type PreliminaryCheckParagraph,
  type PreliminaryCheckPromptInput,
  type PreliminaryCheckTurn,
} from "./preliminary-check-prompt";
export type {
  CheckBand,
  CheckBlock,
  DetectorState,
  DocumentCheck,
  DocumentCheckInput,
  DocumentCheckSeat,
  DocumentCheckSource,
  FlaggedParagraphResult,
  FlaggedSpan,
  LocalDetector,
  ParagraphCheckResult,
} from "./types";
export { isParagraphFlagged } from "./types";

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

/** The one scheduler: the on-screen document editor enlists and feeds it, anyone may read it. */
export const documentCheckSource: DocumentCheckSource = documentCheckScheduler;
