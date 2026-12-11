import type { ReactNode, Ref, UIEventHandler } from "react";

import { cn } from "@/lib/utils";
import { editorColumnChrome } from "./editor-column";

export type EditorSurfaceFrameProps = {
  notices?: ReactNode;
  toolbarLeading?: ReactNode;
  toolbar?: ReactNode;
  toolbarHeld?: ReactNode;
  toolbarTone?: "default" | "review" | null;
  toolbarTrailing?: ReactNode;
  commentMargin?: boolean;
  overlay?: ReactNode;
  children: ReactNode;
  scrollClassName?: string;
  scrollRef?: Ref<HTMLDivElement>;
  onScroll?: UIEventHandler<HTMLDivElement>;
};

export function EditorSurfaceFrame({
  notices,
  toolbarLeading,
  toolbar,
  toolbarHeld,
  toolbarTone,
  toolbarTrailing,
  commentMargin = false,
  overlay,
  children,
  scrollClassName,
  scrollRef,
  onScroll,
}: EditorSurfaceFrameProps) {
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {notices ? (
        <div className={cn(editorColumnChrome, "flex shrink-0 flex-col gap-1.5 pt-2 empty:hidden")}>
          {notices}
        </div>
      ) : null}
      {toolbarLeading || toolbar || toolbarHeld ? (
        <div
          className={cn(
            "flex min-h-8 shrink-0 items-center gap-1 px-3 coarse:min-h-11",
            !toolbar && !toolbarHeld && "has-[[data-leading-slot]:empty]:hidden",
            toolbarHeld && toolbarTone === "review" && "bg-review",
          )}
        >
          {toolbarLeading}
          {toolbarLeading && (toolbar || toolbarHeld) ? (
            <span className="mx-1 h-4 w-px shrink-0 bg-border peer-empty:hidden" aria-hidden />
          ) : null}
          {toolbarHeld ? (
            <div className="flex h-full min-w-0 flex-1 items-center">{toolbarHeld}</div>
          ) : toolbar ? (
            <div className="flex min-w-0 flex-1 items-center">{toolbar}</div>
          ) : (
            <div className="min-w-0 flex-1" />
          )}
          {toolbarTrailing ? (
            <div className="flex shrink-0 items-center justify-end pl-2 has-[>:empty]:hidden">
              {toolbarTrailing}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          data-comments-margin={commentMargin ? "open" : undefined}
          className={cn(
            "relative flex min-h-0 flex-1 flex-col overflow-y-auto scroll-pb-14",
            scrollClassName,
          )}
          data-stable-layout-scroll
          onScroll={onScroll}
        >
          {children}
        </div>
        {overlay}
      </div>
    </div>
  );
}
