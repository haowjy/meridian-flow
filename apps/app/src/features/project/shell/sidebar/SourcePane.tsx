import { type HTMLAttributes, type ReactNode, useState } from "react";
import { ListSectionHeader } from "@/components/ui/list-section";
import { ScrollContainerProvider } from "@/components/ui/virtual-list";
import { dragPayloadKind } from "@/core/editor/landing/drag-payload";
import { dragEdgeScroll } from "@/core/editor/landing/edge-scroll";
import { DropRegion } from "../../context/tree-drop/DropRegion";
import type { TreeDropState } from "../../context/tree-drop/tree-drop";

export type SourceDrop = {
  dropProps: HTMLAttributes<HTMLElement>;
  dropState: TreeDropState;
};

export function SourcePane({
  label,
  heading,
  title,
  actions,
  search,
  beforeList,
  footer,
  drop,
  children,
}: {
  label: string;
  heading?: ReactNode;
  title?: string;
  actions?: ReactNode;
  search?: ReactNode;
  beforeList?: ReactNode;
  footer?: ReactNode;
  drop?: SourceDrop;
  children: ReactNode;
}) {
  return (
    <DropRegion state={drop?.dropState ?? "idle"} className="flex min-h-0 flex-1 flex-col">
      <div {...drop?.dropProps} className="flex min-h-0 flex-1 flex-col outline-none">
        {search ? <div className="shrink-0 px-2 pb-1">{search}</div> : null}
        <ListSectionHeader
          level={2}
          label={label}
          heading={heading}
          title={title}
          actions={actions}
        />
        {beforeList ? <div className="shrink-0">{beforeList}</div> : null}
        <SidebarScroll>{children}</SidebarScroll>
        {footer ? <div className="shrink-0">{footer}</div> : null}
      </div>
    </DropRegion>
  );
}

function SidebarScroll({ children }: { children: ReactNode }) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: scrolling at the edges while dragging.
    <div
      ref={setScroller}
      onDragOver={(event) => {
        if (dragPayloadKind(Array.from(event.dataTransfer.types)) !== "none")
          dragEdgeScroll(event.currentTarget, event.clientY);
      }}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden pb-2"
    >
      <ScrollContainerProvider value={scroller}>{children}</ScrollContainerProvider>
    </div>
  );
}
