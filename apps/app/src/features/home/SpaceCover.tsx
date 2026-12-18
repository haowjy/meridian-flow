import { cn } from "@/lib/utils";

const COVER_TINTS = ["bg-cover-1", "bg-cover-2", "bg-cover-3", "bg-cover-4", "bg-cover-5"] as const;

// Keyed by id, not title, so renaming a Space keeps its cover.
function coverTint(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return COVER_TINTS[Math.abs(hash) % COVER_TINTS.length];
}

export function SpaceCover({
  id,
  title,
  className,
}: {
  id: string;
  title: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn(
        "flex aspect-[2/3] flex-col overflow-hidden rounded-r-lg rounded-l-sm py-4 pr-3.5 pl-4.5 text-foreground shadow-[var(--shadow-raise),inset_3px_0_0_var(--color-border-subtle)]",
        coverTint(id),
        className,
      )}
    >
      <div className="min-w-0">
        <p className="line-clamp-4 text-balance text-lg leading-tight font-semibold tracking-tight break-words">
          {title}
        </p>
        <span className="mt-2.5 block h-px w-7 bg-current opacity-35" />
      </div>
    </div>
  );
}

export function SpaceCoverMini({ id, title }: { id: string; title: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "grid h-13 w-10 shrink-0 place-items-center rounded-r-sm rounded-l-xs text-sm font-semibold text-foreground shadow-raise",
        coverTint(id),
      )}
    >
      {title.trim().charAt(0).toUpperCase()}
    </div>
  );
}
