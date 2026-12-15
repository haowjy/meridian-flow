import { useDevFakeDocumentCheck, useDevFakeLocalDetector } from "./dev-fake";
import type { ParagraphCheckResult } from "./types";

export type { CheckBand, FlaggedSpan, ParagraphCheckResult } from "./types";

export type DetectorEligibility =
  | { kind: "eligible"; backend: "gpu" | "cpu" }
  | { kind: "unsupported"; reason: "mobile" | "low_memory" | "no_fast_compute" };

export type DetectorState =
  | { kind: "unsupported"; reason: "mobile" | "low_memory" | "no_fast_compute"; cached: boolean }
  | { kind: "not_downloaded"; backend: "gpu" | "cpu"; lastError?: "storage" | "network" | "verify" }
  | { kind: "downloading"; backend: "gpu" | "cpu"; receivedBytes: number; totalBytes: number }
  | {
      kind: "installed";
      backend: "gpu" | "cpu";
      enabled: boolean;
      runtime: "idle" | "loading" | "ready" | "unavailable";
    };

export type LocalDetector = {
  state: DetectorState;
  download(): void;
  cancelDownload(): void;
  setEnabled(on: boolean): void;
  remove(): Promise<void>;
  retry(): void;
};

export type CheckBlock = { blockId: string; text: string };

export type DocumentCheck = {
  status:
    | { kind: "off" }
    | { kind: "scanning"; done: number; total: number }
    | { kind: "paused"; done: number; total: number }
    | { kind: "done" };
  backend: "gpu" | "cpu" | null;
  /** Keyed by blockId; findings' start/end are UTF-16 offsets into that block's raw `text`. */
  results: ReadonlyMap<string, ParagraphCheckResult>;
  pause(): void;
  resume(): void;
  ignore(blockId: string, findingId: string): void;
};

const EMPTY_RESULTS: ReadonlyMap<string, ParagraphCheckResult> = new Map();
const INERT_DOCUMENT_CHECK: DocumentCheck = {
  status: { kind: "off" },
  backend: null,
  results: EMPTY_RESULTS,
  pause() {},
  resume() {},
  ignore() {},
};

function useProdStubLocalDetector(): LocalDetector | null {
  return null;
}

function useProdStubDocumentCheck(_input: {
  viewKey: string | null;
  blocks: readonly CheckBlock[];
  editedBlockId: string | null;
  visibleBlockIds: readonly string[];
}): DocumentCheck {
  return INERT_DOCUMENT_CHECK;
}

/**
 * Runtime seam replaced by `meld-runtime` on merge. `import.meta.env.DEV` is
 * statically replaced at build time so `dev-fake.ts` is tree-shaken out of
 * production bundles.
 */
export const useLocalDetector: () => LocalDetector | null = import.meta.env.DEV
  ? useDevFakeLocalDetector
  : useProdStubLocalDetector;

export const useDocumentCheck: (input: {
  viewKey: string | null;
  blocks: readonly CheckBlock[];
  editedBlockId: string | null;
  visibleBlockIds: readonly string[];
}) => DocumentCheck = import.meta.env.DEV ? useDevFakeDocumentCheck : useProdStubDocumentCheck;
