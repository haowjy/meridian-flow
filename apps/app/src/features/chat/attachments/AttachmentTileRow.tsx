import { t } from "@lingui/core/macro";
import { AlertCircle, Image as ImageIcon, RotateCw, X } from "lucide-react";
import { useSyncExternalStore } from "react";
import { attachmentHoverProps, setLinkedHover } from "@/core/uploads/attachments";
import { type UploadState, uploads } from "@/core/uploads/upload-store";
import { fileKindIcon } from "@/features/project/context/context-file-icon";
import { fileBadge } from "@/lib/file-type-label";
import { cn } from "@/lib/utils";
import type { AttachmentTileItem } from "./attachment-model";
import { useUploadThumbnailUrl } from "./upload-preview-cache";

export type AttachmentTileRowProps = {
  items: readonly AttachmentTileItem[];
  variant: "composer" | "sent";
  projectId: string | null;
  onOpen?: (item: AttachmentTileItem) => void;
  onRemove?: (item: AttachmentTileItem) => void;
};

export function AttachmentTileRow({
  items,
  variant,
  projectId,
  onOpen,
  onRemove,
}: AttachmentTileRowProps) {
  if (items.length === 0) return null;
  return (
    <div
      data-attachment-row={variant}
      className={cn(
        "flex flex-wrap gap-2",
        variant === "composer"
          ? "mb-1.5 items-start border-b border-border-subtle px-0.5 pt-0.5 pb-2.5"
          : "mb-1.5 justify-end items-end",
      )}
    >
      {items.map((item) => (
        <AttachmentTile
          key={item.key}
          item={item}
          variant={variant}
          projectId={projectId}
          onOpen={onOpen}
          onRemove={onRemove}
        />
      ))}
    </div>
  );
}

function usePendingUploadState(intakeId: string | null): UploadState | null {
  const local = useSyncExternalStore(
    (listener) => {
      if (!intakeId) return () => {};
      return uploads.subscribe((changed) => {
        if (changed.has(intakeId)) listener();
      });
    },
    () => (intakeId ? uploads.read(intakeId) : null),
    () => null,
  );
  const remoteKind = useSyncExternalStore(
    (listener) => {
      if (!intakeId) return () => {};
      return uploads.subscribe((changed) => {
        if (changed.has(intakeId)) listener();
      });
    },
    () => (intakeId ? (uploads.remote(intakeId)?.kind ?? null) : null),
    () => null,
  );
  if (local) return local;
  if (remoteKind === "uploading") return { kind: "uploading", percent: null };
  if (remoteKind === "abandoned") {
    return { kind: "failed", message: t`The upload didn't finish.`, retryable: false };
  }
  return null;
}

function ProgressRing({ percent, label }: { percent: number | null; label: string }) {
  const size = 30;
  const stroke = 3;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = percent === null ? 28 : Math.min(100, Math.max(4, percent));
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.round(percent)}
      className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[color-mix(in_oklab,var(--color-foreground)_24%,transparent)]"
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className={cn("-rotate-90", percent === null && "motion-safe:animate-spin")}
        aria-hidden
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="color-mix(in oklab, var(--color-background) 38%, transparent)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--color-background)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={percent === null ? undefined : "transition-[stroke-dashoffset] duration-150"}
        />
      </svg>
    </div>
  );
}

function AttachmentTile({
  item,
  variant,
  projectId,
  onOpen,
  onRemove,
}: {
  item: AttachmentTileItem;
  variant: "composer" | "sent";
  projectId: string | null;
  onOpen?: (item: AttachmentTileItem) => void;
  onRemove?: (item: AttachmentTileItem) => void;
}) {
  const uploadState = usePendingUploadState(variant === "composer" ? item.documentId : null);

  const remoteThumb = useUploadThumbnailUrl(
    projectId,
    item.documentId,
    item.isImage && uploadState === null,
  );
  const thumbnailUrl = remoteThumb.src;

  const isUploading = uploadState?.kind === "uploading";
  const isFailed = uploadState?.kind === "failed";
  const retryable = uploadState?.kind === "failed" && uploadState.retryable;
  const failedMessage =
    uploadState?.kind === "failed" ? uploadState.message : t`The upload was stopped.`;

  const tileState = isUploading ? "uploading" : isFailed ? "failed" : "ready";
  const sizeClass = variant === "composer" ? "size-16 md:size-[72px]" : "size-[76px] md:size-24";
  const badge = !item.isImage ? fileBadge(item.name, item.fileType) : null;
  const Icon = !item.isImage ? fileKindIcon(item.name) : null;

  const openable = uploadState === null && Boolean(onOpen);

  const tileBody = item.isImage ? (
    thumbnailUrl ? (
      <img
        src={thumbnailUrl}
        alt={item.name}
        draggable={false}
        onLoad={uploadState === null ? remoteThumb.onLoad : undefined}
        onError={uploadState === null ? remoteThumb.onError : undefined}
        className={cn(
          "block size-full object-cover",
          isUploading && "opacity-45 saturate-[0.7]",
          isFailed && "opacity-30 saturate-[0.4]",
        )}
      />
    ) : (
      <div className="flex size-full items-center justify-center bg-ink-fill text-muted-foreground">
        <ImageIcon className="size-5" aria-hidden />
      </div>
    )
  ) : (
    <div
      className={cn(
        "flex size-full flex-col bg-paper text-left",
        isUploading && "opacity-55",
        isFailed && "opacity-45",
      )}
    >
      <div className="flex min-h-0 flex-1 items-center justify-center px-1.5 pt-1.5 pb-0.5 text-muted-foreground">
        {Icon ? <Icon className={variant === "sent" ? "size-6" : "size-5"} aria-hidden /> : null}
      </div>
      <div
        className={cn(
          "flex min-w-0 items-center border-t border-border-subtle bg-card",
          variant === "sent" ? "gap-1 px-1.5 py-1" : "gap-[3px] px-[5px] py-[3px]",
        )}
      >
        <span
          className={cn(
            "shrink-0 rounded-[3px] px-[3px] py-px font-bold leading-[1.2] tracking-[0.02em]",
            variant === "sent" ? "text-[9px]" : "text-[8.5px]",
            badge?.tone === "pdf"
              ? "bg-destructive-tint text-destructive"
              : badge?.tone === "docx"
                ? "bg-[color-mix(in_oklab,var(--color-primary)_14%,transparent)] text-jade-text"
                : "bg-ink-fill-strong text-foreground",
          )}
        >
          {badge?.label}
        </span>
        <span
          className={cn(
            "min-w-0 truncate font-medium text-foreground",
            variant === "sent" ? "text-[11px]" : "text-[10px]",
          )}
        >
          {item.name}
        </span>
      </div>
    </div>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Pointer hover only mirrors highlight with inline chips; controls inside are native buttons.
    <div
      data-attachment-tile={item.key}
      data-tile-state={tileState}
      title={isFailed ? `${item.name}: ${failedMessage}` : item.name}
      {...attachmentHoverProps(item.key)}
      className={cn(
        "relative shrink-0 overflow-hidden rounded-lg border bg-ink-fill transition-[border-color,box-shadow,opacity] duration-120",
        sizeClass,
        isFailed
          ? "border-[1.5px] border-destructive data-[linked-hover=true]:border-destructive data-[linked-hover=true]:shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-destructive)_28%,transparent)]"
          : "border-border hover:border-focus data-[linked-hover=true]:border-focus data-[linked-hover=true]:shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-focus)_28%,transparent)]",
      )}
    >
      {openable ? (
        <button
          type="button"
          className="focus-ring block size-full p-0 text-left"
          aria-label={
            item.count > 1
              ? t`Open ${item.name} (attached ${item.count} times)`
              : t`Open ${item.name}`
          }
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onOpen?.(item)}
        >
          {tileBody}
        </button>
      ) : (
        <div className="size-full">{tileBody}</div>
      )}

      {isUploading ? (
        <ProgressRing
          percent={uploadState.kind === "uploading" ? uploadState.percent : null}
          label={t`Uploading ${item.name}`}
        />
      ) : null}

      {isFailed ? (
        <div className="absolute inset-0 flex flex-col items-center justify-end bg-[color-mix(in_oklab,var(--color-destructive-tint)_80%,transparent)] px-1 pt-1.5 pb-2">
          {retryable ? (
            <button
              type="button"
              className="focus-ring inline-flex items-center gap-0.5 rounded-md border border-destructive-border bg-card px-1.5 py-0.5 text-[11px] font-semibold text-destructive shadow-raise hover:bg-destructive-tint"
              aria-label={t`Retry uploading ${item.name}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                uploads.retry(item.documentId);
              }}
            >
              <RotateCw className="size-2.5" aria-hidden />
              {t`Retry`}
            </button>
          ) : (
            <AlertCircle className="size-4 text-destructive" aria-hidden />
          )}
        </div>
      ) : null}

      {item.count > 1 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-1 bottom-1 z-[2] rounded-[var(--radius-sm)] bg-[color-mix(in_oklab,var(--color-foreground)_78%,transparent)] px-1 py-px text-[10px] font-semibold leading-[1.2] text-background"
        >
          {`×${item.count}`}
        </span>
      ) : null}

      {variant === "composer" && onRemove ? (
        <button
          type="button"
          className="focus-ring absolute top-1 right-1 z-[2] flex size-5 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--color-foreground)_76%,transparent)] text-background transition-colors hover:bg-foreground"
          aria-label={t`Remove ${item.name}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setLinkedHover(event.currentTarget, item.key, false);
            onRemove(item);
          }}
        >
          <X className="size-2.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
