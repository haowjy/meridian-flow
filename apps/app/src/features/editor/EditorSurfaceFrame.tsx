import { type ReactNode, type Ref, type UIEventHandler, useRef } from "react";

import { useScrollEdges } from "@/hooks/use-scroll-edges";
import { cn } from "@/lib/utils";
import { type CommentMarginState, editorColumnChrome } from "./editor-column";

export type EditorSurfaceFrameProps = {
  notices?: ReactNode;
  toolbar?: ReactNode;
  toolbarHeld?: ReactNode;
  toolbarTone?: "default" | "review" | null;
  toolbarTrailing?: ReactNode;
  commentMargin?: CommentMarginState;
  hasChapterComments?: boolean;
  children: ReactNode;
  textCursor?: boolean;
  scrollClassName?: string;
  scrollRef?: Ref<HTMLDivElement>;
  onScroll?: UIEventHandler<HTMLDivElement>;
};

export function EditorSurfaceFrame({
  notices,
  toolbar,
  toolbarHeld,
  toolbarTone,
  toolbarTrailing,
  commentMargin = "none",
  hasChapterComments = false,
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
      {toolbar || toolbarHeld ? (
        <div
          className={cn(
            "flex min-h-8 shrink-0 items-center coarse:min-h-11",
            toolbarHeld && toolbarTone === "review" && "bg-review",
          )}
        >
          <div className="min-w-0 flex-1 basis-0" />
          {toolbarHeld ? (
            <div className={cn(editorColumnChrome, "flex h-full min-w-0 items-center")}>
              {toolbarHeld}
            </div>
          ) : (
            <ToolbarScroller>{toolbar}</ToolbarScroller>
          )}
          <div className="flex flex-1 basis-0 justify-end pr-3">{toolbarTrailing}</div>
        </div>
      ) : null}
      <div
        ref={scrollRef}
        data-comments-margin={commentMargin !== "none" ? commentMargin : undefined}
        data-chapter-comments={hasChapterComments ? "" : undefined}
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
      className={cn(
        editorColumnChrome,
        "scroll-fade-x min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
      )}
    >
      {children}
    </div>
  );
}
