import { plural } from "@lingui/core/macro";
import type { SkippedPressList } from "@meridian/contracts/drafts";

export function skippedSpaceLabels(skipped: readonly SkippedPressList[]) {
  const unavailable = skipped.filter(({ reason }) => reason === "unavailable").length;
  const readOnly = skipped.length - unavailable;
  const labels: string[] = [];
  if (readOnly)
    labels.push(
      plural(readOnly, { one: "# read-only Space skipped", other: "# read-only Spaces skipped" }),
    );
  if (unavailable)
    labels.push(plural(unavailable, { one: "# Space unavailable", other: "# Spaces unavailable" }));
  return labels;
}
