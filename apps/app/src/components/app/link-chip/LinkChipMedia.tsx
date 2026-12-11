import { t } from "@lingui/core/macro";
import { Image as ImageIcon, RotateCw, X } from "lucide-react";
import { fileBadge } from "@/lib/file-type-label";
import { cn } from "@/lib/utils";

export function LinkChipMedia({
  name,
  fileType,
  isImage,
  thumbnailUrl,
  onThumbnailLoad,
  onThumbnailError,
  dimmed = false,
}: {
  name: string;
  fileType?: string | null;
  isImage: boolean;
  thumbnailUrl?: string | null;
  onThumbnailLoad?: () => void;
  onThumbnailError?: () => void;
  dimmed?: boolean;
}) {
  if (isImage) {
    return (
      <span className="relative inline-flex size-[1em] shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-ink-fill [contain:layout]">
        {thumbnailUrl ? (
          <img
            src={thumbnailUrl}
            alt=""
            draggable={false}
            onLoad={onThumbnailLoad}
            onError={onThumbnailError}
            className={cn("block size-full object-cover", dimmed && "opacity-40 saturate-50")}
          />
        ) : (
          <ImageIcon className="size-2.5 text-muted-foreground" aria-hidden />
        )}
      </span>
    );
  }
  const badge = fileBadge(name, fileType);
  return (
    <span
      className={cn(
        "inline-flex h-[1em] min-w-[1em] shrink-0 items-center justify-center overflow-hidden rounded-[3px] px-0.5 text-[7px] font-bold leading-none tracking-tight [contain:layout]",
        badge.tone === "pdf"
          ? "bg-destructive-tint text-destructive"
          : badge.tone === "docx"
            ? "bg-[color-mix(in_oklab,var(--color-primary)_14%,transparent)] text-jade-text"
            : "bg-ink-fill-strong text-muted-foreground",
      )}
      aria-hidden
    >
      {badge.label}
    </span>
  );
}

export function LinkChipRetryButton({ name, onRetry }: { name: string; onRetry: () => void }) {
  return (
    <button
      type="button"
      className="focus-ring inline-flex shrink-0 items-center gap-0.5 rounded-[var(--radius-sm)] border border-destructive-border bg-card px-1.5 py-0.5 text-[11px] font-semibold leading-none text-destructive hover:bg-destructive-tint"
      aria-label={t`Retry uploading ${name}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onRetry();
      }}
    >
      <RotateCw className="size-2.5" aria-hidden />
      {t`Retry`}
    </button>
  );
}

export function LinkChipRemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      className="focus-ring inline-flex size-[1em] shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground transition-colors hover:bg-ink-fill-strong hover:text-foreground"
      aria-label={t`Remove ${name}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onRemove();
      }}
    >
      <X className="size-2.5" aria-hidden />
    </button>
  );
}
