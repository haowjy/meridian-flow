import type { DocumentView } from "./document-view.js";
import { hashLocateContext, locateBlockByHash } from "./hash-locator.js";
import { hashlineView } from "./hashline-view.js";
import { resolveHeadingSection, resolveSearchScope } from "./scope.js";

/**
 * Hashline with the all-digit-hash fix: when `in` is a bare number (e.g. `3148`)
 * that matches a block hash prefix, resolve it as a hash rather than a 1-based block index.
 */
export const hashlineFixedView: DocumentView = {
  ...hashlineView,
  name: "hashline-fixed",
  resolve(projected, { in: selector, around, headingOnly, allowSlugFallback }) {
    const ctx = hashLocateContext(projected);
    if (headingOnly !== undefined) return resolveHeadingSection(ctx, headingOnly);
    if (typeof selector === "number" && Number.isInteger(selector)) {
      const asHash = locateBlockByHash(ctx, String(selector));
      if (asHash.ok) {
        return {
          ok: true,
          scope: {
            kind: "block",
            blocks: [asHash.block],
            startIndex: asHash.index,
            endIndex: asHash.index,
          },
        };
      }
    }
    if (
      Array.isArray(selector) &&
      selector.length === 2 &&
      typeof selector[0] === "number" &&
      typeof selector[1] === "number" &&
      Number.isInteger(selector[0]) &&
      Number.isInteger(selector[1]) &&
      selector[0] >= 1 &&
      selector[0] <= projected.length &&
      selector[1] > projected.length
    ) {
      return resolveSearchScope(ctx, [selector[0], projected.length], around, {
        allowSlugFallback,
      });
    }
    return resolveSearchScope(ctx, selector, around, { allowSlugFallback });
  },
};
