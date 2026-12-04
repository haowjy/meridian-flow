# Trigger wrap-up without a live model

On a mock stack, start with a short exchange, then use a long tool-free answer from `--mock @<file>` to put the next baseline-anchored request between `warnThresholdTokens` and `compactThresholdTokens`, including the marker. A first request cannot do it. Use a fresh Work chat per variant; queue subsequent mock steps without match filters.

Give wrap-up, summary and resumed reply distinct text. Inspect `compaction_notes` and raw request history. A normal write during wrap-up must go through; a tool result that crosses the ceiling compacts mid-run without retaining the old hint. Crossing directly from below warn, manual compact, and a one-shot 400 maximum-context error bypass the marker. Stop after the marker commits and resume: no second marker.
