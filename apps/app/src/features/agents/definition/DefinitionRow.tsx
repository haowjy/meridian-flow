import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { CSSProperties, ReactNode } from "react";
import { FLASH_MS } from "@/core/editor/extensions/agent-edit-flash";
import { cn } from "@/lib/utils";
import { findingSentence } from "../findings";

const FLASH_STYLE = { "--agent-flash-ms": `${FLASH_MS}ms` } as CSSProperties;

export function DefinitionRow({
  label,
  fieldId,
  htmlFor,
  flashed = false,
  children,
  className,
}: {
  label: ReactNode;
  fieldId?: string;
  htmlFor?: string;
  flashed?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-definition-field={fieldId}
      style={flashed ? FLASH_STYLE : undefined}
      className={cn(
        "grid grid-cols-1 gap-y-1 py-2 @lg:grid-cols-[8.5rem_minmax(0,1fr)] @lg:gap-x-4 @lg:gap-y-0 @lg:py-1.5",
        flashed && "meridian-agent-flash -mx-1.5 rounded-md px-1.5",
        className,
      )}
    >
      {htmlFor ? (
        <label
          htmlFor={htmlFor}
          className="text-xs text-muted-foreground @lg:pt-1 @lg:text-[0.8125rem]"
        >
          {label}
        </label>
      ) : (
        <div className="text-xs text-muted-foreground @lg:pt-1 @lg:text-[0.8125rem]">{label}</div>
      )}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function FieldFindings({
  findings,
  className,
}: {
  findings: readonly AgentFinding[] | undefined;
  className?: string;
}) {
  if (!findings?.length) return null;
  return (
    <div className={cn("mt-1 space-y-0.5", className)}>
      {findings.map((finding, index) => (
        <p
          key={`${finding.code}:${finding.path.join(".")}:${index}`}
          className={cn(
            "text-xs leading-4",
            finding.severity === "error" ? "text-destructive" : "text-warning-ink",
          )}
        >
          {findingSentence(finding)}
        </p>
      ))}
    </div>
  );
}

export function UnaddressableRowNotice({ onReveal }: { onReveal: () => void }) {
  return (
    <p className="mt-1 text-xs leading-4 text-warning-ink">
      <button
        type="button"
        onClick={onReveal}
        className="focus-ring rounded-xs underline underline-offset-2 hover:text-foreground"
      >
        <Trans>Change this in Source</Trans>
      </button>
    </p>
  );
}
