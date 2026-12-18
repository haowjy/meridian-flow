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
  byline,
  className,
}: {
  id: string;
  title: string;
  byline?: string | null;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative flex aspect-[2/3] flex-col overflow-hidden rounded-r-lg rounded-l-sm py-4 pr-3.5 pl-4.5 text-foreground shadow-raise",
        coverTint(id),
        className,
      )}
    >
      {/* The spine is its own element: a hover shadow on the cover would replace an inset one. */}
      <span className="absolute inset-y-0 left-0 w-0.75 bg-border-subtle" />
      <div className="min-w-0">
        <p className="line-clamp-4 font-cover text-balance text-xl leading-tight font-medium break-words">
          {title}
        </p>
        <span className="mt-2.5 block h-px w-7 bg-current opacity-35" />
      </div>
      {byline ? (
        <p className="mt-auto truncate text-[0.625rem] font-medium tracking-widest text-muted-foreground uppercase">
          {byline}
        </p>
      ) : null}
    </div>
  );
}

export function SpaceCoverMini({ id, title }: { id: string; title: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "grid h-13 w-10 shrink-0 place-items-center rounded-r-sm rounded-l-xs font-cover text-base font-medium text-foreground shadow-raise",
        coverTint(id),
      )}
    >
      {title.trim().charAt(0).toUpperCase()}
    </div>
  );
}
