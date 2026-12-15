import { DEBUG_FEATURE_ALLOWED } from "@/core/debug-gate";
import {
  type DocumentCheckSource,
  documentCheckSource,
  useLocalDetector,
} from "@/core/prose-check";
import { devFakeDocumentCheck, useDevFakeEnabled, useDevFakeLocalDetector } from "./dev-fake";

function useDevSwitchDetector() {
  const fakeEnabled = useDevFakeEnabled();
  const real = useLocalDetector();
  const fake = useDevFakeLocalDetector();
  return fakeEnabled ? fake : real;
}

function useDevSwitchSource(): DocumentCheckSource {
  return useDevFakeEnabled() ? devFakeDocumentCheck() : documentCheckSource;
}

const useRealSource = (): DocumentCheckSource => documentCheckSource;

/**
 * Single switch over `@/core/prose-check`: the real runtime in dev and
 * production, and `dev-fake.ts` only when `DEBUG_FEATURE_ALLOWED` and the dev
 * opt-in (`localStorage["flow:prose-check-fake"] === "1"` or
 * `window.__flowProseCheckDev.enable()`) are both set. Production builds drop
 * `dev-fake.ts` entirely.
 */
export const useProseCheckDetector = DEBUG_FEATURE_ALLOWED
  ? useDevSwitchDetector
  : useLocalDetector;

export const useDocumentCheckSource: () => DocumentCheckSource = DEBUG_FEATURE_ALLOWED
  ? useDevSwitchSource
  : useRealSource;
