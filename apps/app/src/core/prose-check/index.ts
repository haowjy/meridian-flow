import type {
  CheckBlock,
  DocumentCheck,
  DocumentCheckInput,
  LocalDetector,
  ParagraphCheckResult,
} from "./types";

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

const EMPTY_RESULTS: ReadonlyMap<string, ParagraphCheckResult> = new Map();
const noop = () => {};

export function useLocalDetector(): LocalDetector | null {
  return null;
}

/** Bound to the one mounted visible editor; viewKey changes on document or Original/Draft switch. */
export function useDocumentCheck(_input: DocumentCheckInput): DocumentCheck {
  return {
    status: { kind: "off" },
    backend: null,
    results: EMPTY_RESULTS,
    pause: noop,
    resume: noop,
    ignore: noop,
  };
}
