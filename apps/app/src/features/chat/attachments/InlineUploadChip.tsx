import { t } from "@lingui/core/macro";
import { Image as ImageIcon, RotateCw, X } from "lucide-react";
import { forwardRef, type HTMLAttributes, type MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { useAttachmentHover } from "./attachment-hover-context";
import { attachmentFileBadge } from "./attachment-model";

export type InlineUploadChipState = "ready" | "uploading" | "failed" | "refused";

export type InlineUploadChipProps = Omit<HTMLAttributes<HTMLSpanElement>, "onClick"> & {
  hoverKey: string;
  name: string;
  fileType: string;
  isImage: boolean;
  thumbnailUrl?: string | null;
  onThumbnailError?: () => void;
  state?: InlineUploadChipState;
  errorMessage?: string;
  onOpen?: (event: MouseEvent<HTMLSpanElement>) => void;
  onClick?: (event: MouseEvent<HTMLSpanElement>) => void;
  onRetry?: () => void;
  onRemove?: () => void;
  chipProps?: HTMLAttributes<HTMLSpanElement> & Record<string, unknown>;
};

export const InlineUploadChip = forwardRef<HTMLSpanElement, InlineUploadChipProps>(
  function InlineUploadChip(
    {
      hoverKey,
      name,
      fileType,
      isImage,
      thumbnailUrl = null,
      onThumbnailError,
      state = "ready",
      errorMessage,
      onOpen,
      onClick,
      onRetry,
      onRemove,
      chipProps,
      className,
      onMouseEnter: propMouseEnter,
      onMouseLeave: propMouseLeave,
      ...restProps
    },
    ref,
  ) {
    const { highlighted, onMouseEnter, onMouseLeave } = useAttachmentHover(hoverKey);
    const badge = !isImage ? attachmentFileBadge(fileType, name) : null;
    const clickable = state === "ready" && Boolean(onOpen);
    const title = errorMessage ? `${name}: ${errorMessage}` : name;

    const {
      onMouseEnter: externalMouseEnter,
      onMouseLeave: externalMouseLeave,
      onClick: externalClick,
      className: externalClassName,
      ...restChipProps
    } = chipProps ?? {};

    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: Callers pass role="link" and keyboard handlers via chipProps/restProps; cannot nest buttons inside a native button.
      // biome-ignore lint/a11y/useKeyWithClickEvents: Keyboard activation (Enter) is wired by callers alongside role="link".
      <span
        ref={ref}
        {...restProps}
        {...restChipProps}
        data-upload-chip={state}
        data-linked-hover={highlighted ? "true" : undefined}
        title={title}
        className={cn(className, externalClassName)}
        onMouseEnter={(event) => {
          onMouseEnter();
          propMouseEnter?.(event);
          externalMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          onMouseLeave();
          propMouseLeave?.(event);
          externalMouseLeave?.(event);
        }}
        onClick={(event) => {
          onClick?.(event);
          externalClick?.(event);
          if (clickable) onOpen?.(event);
        }}
      >
        {isImage ? (
          <span className="relative inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[3px] bg-ink-fill">
            {thumbnailUrl ? (
              <img
                src={thumbnailUrl}
                alt=""
                draggable={false}
                onError={onThumbnailError}
                className={cn(
                  "block size-full object-cover",
                  state === "uploading" && "opacity-40 saturate-50",
                  (state === "failed" || state === "refused") && "opacity-35 saturate-50",
                )}
              />
            ) : (
              <ImageIcon className="size-2.5 text-muted-foreground" aria-hidden />
            )}
          </span>
        ) : (
          <span
            className={cn(
              "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-[3px] px-0.5 text-[7px] font-bold tracking-tight",
              badge?.tone === "pdf"
                ? "bg-destructive-tint text-destructive"
                : badge?.tone === "docx"
                  ? "bg-[color-mix(in_oklab,var(--color-primary)_14%,transparent)] text-jade-text"
                  : "bg-ink-fill-strong text-muted-foreground",
            )}
            aria-hidden
          >
            {badge?.label}
          </span>
        )}
        <span className="max-w-[126px] truncate">{name}</span>
        {state === "failed" && onRetry ? (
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
        ) : null}
        {onRemove ? (
          <button
            type="button"
            className="focus-ring inline-flex size-[17px] shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground transition-colors hover:bg-ink-fill-strong hover:text-foreground"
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
        ) : null}
      </span>
    );
  },
);
