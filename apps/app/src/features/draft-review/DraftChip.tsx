import type { ReactNode } from "react";
import { Chip } from "@/components/ui/chip";
import { ChooserMark } from "@/components/ui/marks";
import { cn } from "@/lib/utils";

type DraftChipState = "live" | "pending" | "draft" | "failed";

const TONE = {
  live: "neutral",
  pending: "neutral",
  draft: "jade",
  failed: "destructive",
} as const satisfies Record<DraftChipState, string>;

const NEUTRAL_RESPONSE =
  "border-transparent bg-ink-fill text-foreground group-hover/chip:bg-ink-fill-strong group-popup-open/chip:bg-ink-fill-strong";

const RESPONSE: Record<DraftChipState, string> = {
  live: NEUTRAL_RESPONSE,
  pending: NEUTRAL_RESPONSE,
  draft: "group-hover/chip:bg-primary/20 group-popup-open/chip:bg-primary/20",
  failed: "",
};

export function draftChipHitClass(touch: boolean): string {
  return cn(
    "focus-ring group/chip inline-flex shrink-0 items-center rounded-md",
    touch ? "min-h-11" : "coarse:min-h-11",
  );
}

export function DraftChipFace({
  state,
  menu = false,
  touch = false,
  children,
}: {
  state: DraftChipState;
  menu?: boolean;
  touch?: boolean;
  children: ReactNode;
}) {
  return (
    <Chip
      tone={TONE[state]}
      className={cn(
        RESPONSE[state],
        menu && "min-w-[4.25rem] justify-between",
        touch && "h-8 px-2.5 text-sm",
      )}
    >
      <span>{children}</span>
      {menu ? <ChooserMark className="-mr-0.5" /> : null}
    </Chip>
  );
}
