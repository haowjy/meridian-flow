// Temporary A/B highlight switcher; delete once the owner picks a treatment.

import { useCallback, useSyncExternalStore } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type CommentHighlightVariant = "a" | "b" | "c" | "d";

const STORAGE_KEY = "meridian.experiment.comment-highlight";
const CHANGE_EVENT = "meridian:comment-highlight-change";

const VARIANTS: readonly { id: CommentHighlightVariant; label: string; description: string }[] = [
  { id: "a", label: "A", description: "Highlight A: Amber fill" },
  { id: "b", label: "B", description: "Highlight B: Amber underline, fill when open" },
  { id: "c", label: "C", description: "Highlight C: Faint ink fill" },
  { id: "d", label: "D", description: "Highlight D: Jade underline, fill when open" },
];

function isVariant(value: string | null): value is CommentHighlightVariant {
  return value === "a" || value === "b" || value === "c" || value === "d";
}

function readVariant(): CommentHighlightVariant {
  if (typeof window === "undefined") return "a";
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isVariant(stored) ? stored : "a";
  } catch {
    return "a";
  }
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, listener);
  };
}

export function useCommentHighlightVariant(): [
  CommentHighlightVariant,
  (next: CommentHighlightVariant) => void,
] {
  const variant = useSyncExternalStore<CommentHighlightVariant>(subscribe, readVariant, () => "a");
  const setVariant = useCallback((next: CommentHighlightVariant) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);
  return [variant, setVariant];
}

export function CommentHighlightSwitcher({
  value,
  onChange,
}: {
  value: CommentHighlightVariant;
  onChange: (next: CommentHighlightVariant) => void;
}) {
  return (
    <fieldset
      aria-label="Comment highlight test"
      data-comment-highlight-switcher=""
      className="flex shrink-0 items-center rounded-md border border-border-subtle bg-paper p-0.5"
    >
      {VARIANTS.map((variant) => {
        const active = value === variant.id;
        return (
          <Tooltip key={variant.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={variant.description}
                aria-pressed={active}
                onClick={() => onChange(variant.id)}
                className={cn(
                  "inline-flex h-5 min-w-5 items-center justify-center rounded-sm px-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                  active
                    ? "bg-ink-fill-strong text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {variant.label}
              </button>
            </TooltipTrigger>
            <TooltipContent>{variant.description}</TooltipContent>
          </Tooltip>
        );
      })}
    </fieldset>
  );
}
