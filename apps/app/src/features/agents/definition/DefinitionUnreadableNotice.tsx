import { Trans } from "@lingui/react/macro";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { UnreadableNoticeInfo } from "./definition-view";

const ACTION_CLASS = "shrink-0 coarse:-my-2.5 coarse:h-11";

export function DefinitionUnreadableNotice({
  notice,
  tone,
  canAddSettings,
  onShowSource,
  onAddSettings,
}: {
  notice: UnreadableNoticeInfo;
  tone: "soft" | "destructive";
  canAddSettings: boolean;
  onShowSource?: () => void;
  onAddSettings?: () => void;
}) {
  return (
    <div
      data-definition-unreadable-notice=""
      data-definition-unreadable-code={notice.code}
      role="status"
      className={cn(
        "flex min-h-8 items-center gap-2 rounded-md border py-1.5 pr-1.5 pl-2.5 text-xs",
        tone === "soft"
          ? "border-warning/40 bg-warning-tint text-warning-ink"
          : "border-destructive-border bg-destructive-tint text-destructive",
      )}
    >
      <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-medium">
          <Trans>The settings at the top can't be read.</Trans>
        </span>{" "}
        <span className="text-foreground">{notice.detail}</span>
      </p>
      {notice.missingFrontmatter && canAddSettings && onAddSettings ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className={ACTION_CLASS}
          onClick={onAddSettings}
        >
          <Trans>Add settings</Trans>
        </Button>
      ) : null}
      {onShowSource ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className={ACTION_CLASS}
          onClick={onShowSource}
        >
          <Trans>Show Markdown</Trans>
        </Button>
      ) : null}
    </div>
  );
}
