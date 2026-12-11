import { t } from "@lingui/core/macro";
import type { BranchControls } from "@meridian/thread-client";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { TURN_ACTION_TOOLTIP_SIDE } from "./turn-action-tooltip";

export type VersionSwitcherProps = {
  controls: BranchControls;
  switching?: boolean;
  onSwitch: (targetTurnId: string) => void;
};

export function VersionSwitcher({ controls, switching = false, onSwitch }: VersionSwitcherProps) {
  const current = controls.index + 1;
  const { total, prevId, nextId } = controls;

  return (
    <fieldset
      aria-label={t`Version ${current} of ${total}`}
      aria-busy={switching || undefined}
      data-version-switcher=""
      className="m-0 inline-flex shrink-0 items-center gap-0.5 border-0 p-0 text-xs text-muted-foreground tabular-nums"
    >
      <IconButton
        type="button"
        label={t`Previous version`}
        tooltipSide={TURN_ACTION_TOOLTIP_SIDE}
        data-version-action="prev"
        disabled={!prevId || switching}
        onClick={() => {
          if (prevId) onSwitch(prevId);
        }}
      >
        <ChevronLeft aria-hidden />
      </IconButton>
      <span className="px-0.5 select-none" aria-hidden="true" data-version-count="">
        {current} / {total}
      </span>
      <IconButton
        type="button"
        label={t`Next version`}
        tooltipSide={TURN_ACTION_TOOLTIP_SIDE}
        data-version-action="next"
        disabled={!nextId || switching}
        onClick={() => {
          if (nextId) onSwitch(nextId);
        }}
      >
        <ChevronRight aria-hidden />
      </IconButton>
    </fieldset>
  );
}
