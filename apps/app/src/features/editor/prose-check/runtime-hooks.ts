import {
  type DocumentCheck,
  type DocumentCheckInput,
  type LocalDetector,
  useDocumentCheck,
  useLocalDetector,
} from "@/core/prose-check";
import { useDevFakeDocumentCheck, useDevFakeLocalDetector } from "./dev-fake";

/**
 * Stand-in wrapper over `@/core/prose-check` so `apps/app/src/core/prose-check/index.ts`
 * stays identical to `meld-runtime`'s seam commit. `import.meta.env.DEV` is statically
 * replaced at build time so `dev-fake.ts` is tree-shaken out of production bundles.
 * Once `meld-runtime` merges, switch callers directly to `useLocalDetector` / `useDocumentCheck`.
 */
export const useProseCheckDetector: () => LocalDetector | null = import.meta.env.DEV
  ? useDevFakeLocalDetector
  : useLocalDetector;

export const useProseCheckDocument: (input: DocumentCheckInput) => DocumentCheck = import.meta.env
  .DEV
  ? useDevFakeDocumentCheck
  : useDocumentCheck;
