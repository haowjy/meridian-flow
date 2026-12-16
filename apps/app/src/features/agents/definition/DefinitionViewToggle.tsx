import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Code2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function DefinitionViewToggle({
  inSource,
  canReturnToFields,
  draftReview = false,
  onToggle,
}: {
  inSource: boolean;
  canReturnToFields: boolean;
  draftReview?: boolean;
  onToggle: () => void;
}) {
  useLingui();
  const pressed = draftReview || inSource;
  const locked = draftReview || (inSource && !canReturnToFields);
  const tooltip = draftReview
    ? t`Raw Markdown is shown while reviewing AI changes`
    : t`View and edit the underlying Markdown file (YAML settings and instructions)`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="quiet"
          size="xs"
          data-definition-view-toggle=""
          aria-pressed={pressed}
          aria-disabled={locked || undefined}
          onClick={(event) => {
            if (locked) {
              event.preventDefault();
              return;
            }
            onToggle();
          }}
        >
          <Code2 aria-hidden className="size-3.5 shrink-0" />
          <span>{t`Markdown`}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}
