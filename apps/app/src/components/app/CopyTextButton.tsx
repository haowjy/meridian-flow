import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import { DENSE_HIT_AREA } from "@/components/ui/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const COPIED_RESET_MS = 1500;

type CopyTextButtonProps = React.ComponentProps<typeof Button> & {
  text: string;
  html?: string | (() => string);
  copiedContent?: React.ReactNode;
  copiedLabel?: string;
  onCopiedChange?: (copied: boolean) => void;
};

export function CopyTextButton({
  text,
  html,
  children,
  copiedContent,
  copiedLabel,
  onCopiedChange,
  onClick,
  ...buttonProps
}: CopyTextButtonProps) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current != null) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  async function handleCopy() {
    try {
      if (html && typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
        const richHtml = typeof html === "function" ? html() : html;
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([richHtml], { type: "text/html" }),
            "text/plain": new Blob([text], { type: "text/plain" }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(text);
      }
    } catch (error) {
      notifyFailure({ key: "copy-text", title: t`Couldn't copy`, brief: true, detail: error });
      return;
    }
    setCopied(true);
    onCopiedChange?.(true);
    if (resetTimerRef.current != null) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      onCopiedChange?.(false);
    }, COPIED_RESET_MS);
  }

  const feedback = copiedContent ?? <Trans>Copied</Trans>;

  return (
    <Button
      type="button"
      {...buttonProps}
      aria-label={copied && copiedLabel ? copiedLabel : buttonProps["aria-label"]}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) void handleCopy();
      }}
    >
      <span className="inline-grid place-items-center">
        <span
          aria-hidden={copied || undefined}
          className={cn(
            "col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5",
            copied && "invisible",
          )}
        >
          {children}
        </span>
        <span
          aria-hidden={!copied || undefined}
          className={cn(
            "col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5",
            !copied && "invisible",
          )}
        >
          {feedback}
        </span>
      </span>
    </Button>
  );
}

type TooltipSide = React.ComponentProps<typeof TooltipContent>["side"];

/**
 * The one icon-only Copy control: 24px, so it sits on a single 24px line box
 * (`CopyableBlock`, a code block's first line, the turn action row).
 */
export function CopyIconButton({
  text,
  html,
  label,
  tooltipSide,
  className,
}: {
  text: string;
  html?: string | (() => string);
  label?: string;
  tooltipSide?: TooltipSide;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copyLabel = label ?? t`Copy`;
  const copiedLabel = t`Copied`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <CopyTextButton
          text={text}
          html={html}
          variant="quiet"
          size="icon-xs"
          data-touch="dense"
          aria-label={copyLabel}
          copiedLabel={copiedLabel}
          copiedContent={<Check aria-hidden />}
          onCopiedChange={setCopied}
          className={cn(DENSE_HIT_AREA, className)}
        >
          <Copy aria-hidden />
        </CopyTextButton>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{copied ? copiedLabel : copyLabel}</TooltipContent>
    </Tooltip>
  );
}
