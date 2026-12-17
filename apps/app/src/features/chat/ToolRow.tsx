import { t } from "@lingui/core/macro";
import { isToolNotRunResult, isToolStoppedResult } from "@meridian/contracts/protocol";
import { heldCallReason } from "@meridian/contracts/threads";
import { bashResult, type ToolView, toolFailed } from "@meridian/thread-client";
import { Pause } from "lucide-react";
import { memo, useMemo } from "react";
import { ActivityRow, type ActivityRowStatus } from "./ActivityRow";
import { descriptorFor, endedToolActivityLabel } from "./command-descriptor";
import { useOwnerNames } from "./owner-names";
import { errorMessageExpand } from "./tool-failure";
import { EndedCallTitle, rendererFor } from "./tool-renderers";

export type ToolRowProps = {
  tool: ToolView;
  threadId?: string;
};

function ToolRowComponent({ tool, threadId }: ToolRowProps) {
  if (heldCallReason(tool.result) !== null) return <HeldToolRow tool={tool} />;
  return <ExecutedToolRow tool={tool} threadId={threadId} />;
}

function HeldToolRow({ tool }: { tool: ToolView }) {
  const names = useOwnerNames();
  const title =
    heldCallReason(tool.result) === "write_target_changed"
      ? t`Not run after the switch: ${endedToolActivityLabel(tool, names)}`
      : t`Not run before the summary`;
  return (
    <div data-tool-call-id={tool.toolCallId ?? undefined}>
      <ActivityRow Icon={Pause} title={title} status="done" />
    </div>
  );
}

function ExecutedToolRow({ tool, threadId }: ToolRowProps) {
  const renderer = rendererFor(tool.toolName);
  const ended = isToolNotRunResult(tool.result) || isToolStoppedResult(tool.result);
  const isRunningBash =
    tool.toolName === "bash" && bashResult(tool.result)?.task?.status === "running";
  const status: ActivityRowStatus =
    tool.status === "partial" || isRunningBash ? "running" : toolFailed(tool) ? "error" : "done";
  const presentation = useMemo(() => {
    const renderChild = (child: ToolView) => <ToolRow tool={child} threadId={threadId} />;
    return ended
      ? { title: <EndedCallTitle tool={tool} />, expand: undefined }
      : {
          title: renderer.title(tool, threadId),
          expand:
            renderer.expand?.(tool, renderChild, threadId) ?? errorMessageExpand(tool) ?? undefined,
        };
  }, [renderer, tool, ended, threadId]);
  return (
    <div data-tool-call-id={tool.toolCallId ?? undefined}>
      <ActivityRow
        Icon={descriptorFor(tool).Icon}
        title={presentation.title}
        status={status}
        expand={presentation.expand}
      />
    </div>
  );
}

export const ToolRow = memo(ToolRowComponent);
ToolRow.displayName = "ToolRow";
