import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  DocumentPreview,
  DocumentPreviewSnippet,
} from "@/features/editor/surfaces/link/DocumentPreviewContent";
import { cn } from "@/lib/utils";

/**
 * Compact document/reference card shared by the References margin panel and the notes popout home
 * tab. Clicking the card body runs `onClick`; optional `trailing` controls sit above the card link.
 */
export function ReferenceCard({
  projectId,
  documentId,
  title,
  subtitle,
  icon: Icon,
  ariaLabel,
  onClick,
  trailing,
  missing = false,
  active = false,
  preview = "snippet",
  dataKind,
}: {
  projectId: string | null;
  documentId: string | null;
  title: string;
  subtitle?: string | null;
  icon: LucideIcon;
  ariaLabel: string;
  onClick: () => void;
  trailing?: ReactNode;
  missing?: boolean;
  active?: boolean;
  preview?: "none" | "snippet" | "full";
  dataKind?: string;
}) {
  const cardClass = cn(
    "relative flex flex-col gap-1.5 rounded-lg border p-3 text-left transition-colors",
    missing
      ? active
        ? "border-dashed border-foreground/30 bg-card/60 shadow-float"
        : "border-dashed border-border-subtle bg-transparent hover:border-border"
      : active
        ? "border-foreground/25 bg-card shadow-float"
        : "border-border-subtle bg-card hover:border-border",
  );

  const details = (
    <>
      {subtitle ? (
        <div className="-mt-1 truncate pl-5 text-[11px] leading-snug text-muted-foreground">
          {subtitle}
        </div>
      ) : null}

      {preview !== "none" && projectId && documentId ? (
        preview === "full" ? (
          <div className="flex flex-col gap-1.5 pt-0.5">
            <DocumentPreview
              projectId={projectId}
              documentId={documentId}
              frameClassName="pointer-events-none"
            />
          </div>
        ) : (
          <DocumentPreviewSnippet projectId={projectId} documentId={documentId} title={title} />
        )
      ) : null}
    </>
  );

  if (!trailing) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel}
        data-links-panel-row={dataKind}
        data-active={active ? "true" : undefined}
        className={cn(cardClass, "focus-ring w-full cursor-pointer")}
      >
        <div className="flex w-full items-center gap-1.5">
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-xs leading-snug font-medium text-foreground">{title}</span>
        </div>
        {details}
      </button>
    );
  }

  return (
    <div
      data-links-panel-row={dataKind}
      data-active={active ? "true" : undefined}
      className={cardClass}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onClick}
          aria-label={ariaLabel}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded text-left focus-visible:outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-focus"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-xs leading-snug font-medium text-foreground">{title}</span>
        </button>

        <div className="relative z-10 flex shrink-0 items-center gap-1">{trailing}</div>
      </div>

      {details}
    </div>
  );
}
