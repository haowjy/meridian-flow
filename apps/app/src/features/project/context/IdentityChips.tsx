import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { FolderDown, TriangleAlert } from "lucide-react";

import { Chip } from "@/components/ui/chip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const appear = "motion-safe:animate-in motion-safe:fade-in";

export function ChooseHomeChip({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip hoverable>
      <TooltipTrigger asChild>
        <Chip asChild tone="neutral" interactive className={`focus-ring cursor-pointer ${appear}`}>
          <button type="button" aria-label={t`File this document`} onClick={onClick}>
            <FolderDown aria-hidden className="size-3" />
            <span className="@max-md:hidden">
              <Trans>File it</Trans>
            </span>
          </button>
        </Chip>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-60">
        <Trans>Unfiled</Trans>
      </TooltipContent>
    </Tooltip>
  );
}

export function DeviceOnlyChip() {
  const label = t`Only on this device`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Chip role="status" tone="warning" className={appear}>
          <TriangleAlert aria-hidden className="size-3" />
          <span className="@max-md:hidden">{label}</span>
        </Chip>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
