import { t } from "@lingui/core/macro";
import { isToolNotRunResult } from "@meridian/contracts/protocol";
import type { ToolView, ViewItem } from "@meridian/thread-client";
import { endedToolActivityLabel } from "./command-descriptor";
import { useOwnerNames } from "./owner-names";

const MOST_NAMED = 3;

export function callsThatDidNotRun(items: readonly ViewItem[]): ToolView[] {
  return items.flatMap((item) =>
    item.kind === "process"
      ? item.runs.flatMap((run) =>
          run.kind === "activity"
            ? run.tools.filter(
                (tool) => tool.status === "partial" || isToolNotRunResult(tool.result),
              )
            : [],
        )
      : [],
  );
}

export function TurnStoppedLine({
  stopped,
  notRun,
}: {
  stopped: boolean;
  notRun: readonly ToolView[];
}) {
  const names = useOwnerNames();
  const named = notRun
    .slice(0, MOST_NAMED)
    .map((tool) => endedToolActivityLabel(tool, names))
    .join(", ");
  const more = notRun.length - MOST_NAMED;
  const calls = more > 0 ? t`${named} and ${more} more` : named;
  const text = !notRun.length
    ? t`Stopped.`
    : stopped
      ? t`Stopped. Didn't run: ${calls}.`
      : t`Didn't run: ${calls}.`;
  return (
    <p className="text-xs text-muted-foreground" data-turn-stopped>
      {text}
    </p>
  );
}
