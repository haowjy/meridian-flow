import type { ReactNode, Ref, UIEventHandler } from "react";

import { ToolbarDivider } from "@/components/ui/toolbar-divider";
import { cn } from "@/lib/utils";
import { editorColumnChrome } from "./editor-column";

export type EditorSurfaceFrameProps = {
  notices?: ReactNode;
  toolbarLeading?: ReactNode;
  toolbar?: ReactNode;
  toolbarHeld?: ReactNode;
  toolbarTrailing?: ReactNode;
  subheader?: ReactNode;
  bottomNotices?: ReactNode;
  bottomDock?: ReactNode;
  bottomTrailing?: ReactNode;
  bottomTrailingAbove?: ReactNode;
  bottomTrailingRef?: Ref<HTMLDivElement>;
  hasBottomDock?: boolean;
  commentMargin?: boolean;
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
  toolbarTrailing,
  subheader,
  bottomNotices,
  bottomDock,
  bottomTrailing,
  bottomTrailingAbove,
  bottomTrailingRef,
  hasBottomDock = false,
  commentMargin = false,
  children,
  scrollClassName,
  scrollRef,
  onScroll,
}: EditorSurfaceFrameProps) {
  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col">
      {notices ? (
        <div className={cn(editorColumnChrome, "flex shrink-0 flex-col gap-1.5 pt-2 empty:hidden")}>
          {notices}
        </div>
      ) : null}
      {toolbarLeading || toolbar || toolbarHeld || toolbarTrailing ? (
        <div
          className={cn(
            "flex min-h-8 shrink-0 items-center gap-1 px-3 coarse:min-h-11",
            !toolbar &&
              !toolbarHeld &&
              "has-[[data-leading-slot]:empty]:has-[[data-document-identity-row]:empty]:hidden",
          )}
        >
          {toolbarLeading}
          {toolbarLeading && (toolbar || toolbarHeld) ? (
            <ToolbarDivider className="peer-empty:hidden" />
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
      {subheader}
      <div
        ref={scrollRef}
        data-comments-margin={commentMargin ? "open" : undefined}
        className={cn(
          "relative isolate flex min-h-0 flex-1 flex-col overflow-y-auto",
          hasBottomDock ? "scroll-pb-32 pb-32" : "scroll-pb-14",
          scrollClassName,
        )}
        data-stable-layout-scroll
        onScroll={onScroll}
      >
        {children}
      </div>
      {bottomNotices || bottomDock || bottomTrailing || bottomTrailingAbove ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20">
          {bottomNotices || bottomDock ? (
            <div className="flex flex-col items-center gap-2 px-3 pb-20">
              {bottomNotices}
              {bottomDock}
            </div>
          ) : null}
          {bottomTrailing || bottomTrailingAbove ? (
            <div
              ref={bottomTrailingRef}
              className="pointer-events-none absolute right-4 bottom-3 z-30 flex max-w-[calc(100%-2rem)] flex-col items-end"
            >
              {bottomTrailingAbove ? (
                <div className="pointer-events-auto">{bottomTrailingAbove}</div>
              ) : null}
              {bottomTrailing ? (
                <div className="pointer-events-auto flex max-w-full items-center gap-2.5 rounded-full border border-border-subtle bg-card/95 px-2.5 py-1 text-xs text-muted-foreground shadow-raise select-text empty:hidden">
                  {bottomTrailing}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
