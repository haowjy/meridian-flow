import { DEBUG_FEATURE_ALLOWED } from "@/core/debug-gate";
import {
  type DocumentCheck,
  type DocumentCheckInput,
  type LocalDetector,
  useDocumentCheck,
  useLocalDetector,
} from "@/core/prose-check";
import { useDevFakeDocumentCheck, useDevFakeEnabled, useDevFakeLocalDetector } from "./dev-fake";

const IDLE_REAL_INPUT: DocumentCheckInput = {
  viewKey: null,
  blocks: [],
  editedBlockId: null,
  visibleBlockIds: [],
};

function useDevSwitchDetector(): LocalDetector | null {
  const fakeEnabled = useDevFakeEnabled();
  const real = useLocalDetector();
  const fake = useDevFakeLocalDetector();
  return fakeEnabled ? fake : real;
}

function useDevSwitchDocument(input: DocumentCheckInput): DocumentCheck {
  const fakeEnabled = useDevFakeEnabled();
  const real = useDocumentCheck(fakeEnabled ? IDLE_REAL_INPUT : input);
  const fake = useDevFakeDocumentCheck(fakeEnabled ? input : IDLE_REAL_INPUT);
  return fakeEnabled ? fake : real;
}

/**
 * Single switch over `@/core/prose-check`:
 * - Uses the real runtime hooks by default in both dev and production.
 * - Uses `dev-fake.ts` only when `DEBUG_FEATURE_ALLOWED` is true AND the dev
 *   opt-in flag (`localStorage["flow:prose-check-fake"] === "1"` or
 *   `window.__flowProseCheckDev.enable()`) is set.
 * - In production builds (`DEBUG_FEATURE_ALLOWED === false`), Vite/Rollup
 *   dead-code-eliminates `dev-fake.ts` from the bundle.
 */
export const useProseCheckDetector: () => LocalDetector | null = DEBUG_FEATURE_ALLOWED
  ? useDevSwitchDetector
  : useLocalDetector;

export const useProseCheckDocument: (input: DocumentCheckInput) => DocumentCheck =
  DEBUG_FEATURE_ALLOWED ? useDevSwitchDocument : useDocumentCheck;
