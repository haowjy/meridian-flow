import {
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useContext,
  useRef,
} from "react";
import { ListSectionHeader } from "@/components/ui/list-section";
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
  title,
  actions,
  search,
  beforeList,
  footer,
  drop,
  children,
}: {
  label: string;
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
        <ListSectionHeader level={2} label={label} title={title} actions={actions} />
        {beforeList ? <div className="shrink-0">{beforeList}</div> : null}
        <SidebarScroll>{children}</SidebarScroll>
        {footer ? <div className="shrink-0">{footer}</div> : null}
      </div>
    </DropRegion>
  );
}

const SidebarScrollContext = createContext<RefObject<HTMLDivElement | null> | null>(null);

export function useSidebarScrollElement(): RefObject<HTMLDivElement | null> | null {
  return useContext(SidebarScrollContext);
}

function SidebarScroll({ children }: { children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: scrolling at the edges while dragging.
    <div
      ref={scroller}
      onDragOver={(event) => {
        if (dragPayloadKind(Array.from(event.dataTransfer.types)) !== "none")
          dragEdgeScroll(scroller.current, event.clientY);
      }}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden pb-2"
    >
      <SidebarScrollContext.Provider value={scroller}>{children}</SidebarScrollContext.Provider>
    </div>
  );
}
