import { type ReactNode, type Ref, type UIEventHandler, useRef } from "react";

import { useScrollEdges } from "@/hooks/use-scroll-edges";
import { cn } from "@/lib/utils";
import { editorColumnChrome } from "./editor-column";

export type EditorSurfaceFrameProps = {
  notices?: ReactNode;
  toolbarLeading?: ReactNode;
  toolbar?: ReactNode;
  toolbarHeld?: ReactNode;
  toolbarTone?: "default" | "review" | null;
  toolbarTrailing?: ReactNode;
  children: ReactNode;
  textCursor?: boolean;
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
  children,
  textCursor,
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
            <span
              className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle peer-empty:hidden"
              aria-hidden
            />
          ) : null}
          {toolbarHeld ? (
            <div className="flex h-full min-w-0 flex-1 items-center">{toolbarHeld}</div>
          ) : toolbar ? (
            <ToolbarScroller>{toolbar}</ToolbarScroller>
          ) : (
            <div className="min-w-0 flex-1" />
          )}
          {toolbarTrailing ? (
            <div className="flex shrink-0 items-center justify-end pl-2">{toolbarTrailing}</div>
          ) : null}
        </div>
      ) : null}
      <div
        ref={scrollRef}
        className={cn(
          "relative flex min-h-0 flex-1 flex-col overflow-y-auto",
          textCursor && "cursor-text",
          scrollClassName,
        )}
        data-stable-layout-scroll
        onScroll={onScroll}
      >
        {children}
      </div>
    </div>
  );
}

function ToolbarScroller({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const more = useScrollEdges(ref);
  return (
    <div
      ref={ref}
      data-more-start={more.start || undefined}
      data-more-end={more.end || undefined}
      className="scroll-fade-x min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {children}
    </div>
  );
}
