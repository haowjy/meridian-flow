import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Code2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function DefinitionViewToggle({
  inSource,
  canReturnToFields,
  onToggle,
}: {
  inSource: boolean;
  canReturnToFields: boolean;
  onToggle: () => void;
}) {
  useLingui();
  const locked = inSource && !canReturnToFields;
  const tooltip = t`View and edit the raw file (YAML properties and Markdown)`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="quiet"
          size="xs"
          data-definition-view-toggle=""
          aria-pressed={inSource}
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
          <span>{t`Raw`}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}
