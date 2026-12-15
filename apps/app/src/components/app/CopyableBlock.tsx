import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { CopyIconButton } from "./CopyTextButton";

/**
 * A value the writer copies out of Flow: a command, a prompt, a URL, a one-time link.
 * Every line box is 24px and the actions are 24px controls, so they sit on line 1 whether
 * the value is one line or ten. The actions column takes its own width; text never runs
 * under it.
 */
export function CopyableBlock({
  text,
  copyLabel,
  kind = "code",
  linePrefix,
  actions,
  className,
}: {
  text: string;
  copyLabel?: string;
  /** `code` for commands and URLs, `prose` for a prompt the writer pastes into a chat. */
  kind?: "code" | "prose";
  /** Shown before each line and left out of the copy: `$` for a shell, `›` for an agent's prompt. */
  linePrefix?: string;
  /** More 24px icon controls beside Copy, such as an Open link. */
  actions?: ReactNode;
  className?: string;
}) {
  const lines = text.split("\n");
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-md border border-border-subtle bg-ink-fill py-2 pr-2 pl-3",
        className,
      )}
    >
      {kind === "prose" ? (
        <p className="min-w-0 flex-1 text-sm leading-6 text-foreground">{text}</p>
      ) : (
        <code className="min-w-0 flex-1 font-mono text-xs leading-6 text-foreground">
          {lines.map((line, index) => (
            <span key={index} className="flex gap-2">
              {linePrefix ? (
                <span className="shrink-0 text-muted-foreground select-none" aria-hidden>
                  {linePrefix}
                </span>
              ) : null}
              <span className="min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">{line}</span>
            </span>
          ))}
        </code>
      )}
      <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-border bg-card shadow-float">
        {actions}
        <CopyIconButton text={text} label={copyLabel} />
      </div>
    </div>
  );
}
