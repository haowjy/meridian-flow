import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { createPortal } from "react-dom";

export type DocumentToolbarTone = "default" | "review";

type Slot = {
  element: HTMLElement | null;
  setElement: Dispatch<SetStateAction<HTMLElement | null>>;
  leading: HTMLElement | null;
  setLeading: Dispatch<SetStateAction<HTMLElement | null>>;
  toolbar: HTMLElement | null;
  setToolbar: Dispatch<SetStateAction<HTMLElement | null>>;
  overlay: HTMLElement | null;
  setOverlay: Dispatch<SetStateAction<HTMLElement | null>>;
  toolbarTone: DocumentToolbarTone | null;
  setToolbarTone: Dispatch<SetStateAction<DocumentToolbarTone | null>>;
};

const DocumentStateSlotContext = createContext<Slot | null>(null);

export function DocumentStateSlotProvider({ children }: { children: ReactNode }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [leading, setLeading] = useState<HTMLElement | null>(null);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const [overlay, setOverlay] = useState<HTMLElement | null>(null);
  const [toolbarTone, setToolbarTone] = useState<DocumentToolbarTone | null>(null);
  return (
    <DocumentStateSlotContext.Provider
      value={{
        element,
        setElement,
        leading,
        setLeading,
        toolbar,
        setToolbar,
        overlay,
        setOverlay,
        toolbarTone,
        setToolbarTone,
      }}
    >
      {children}
    </DocumentStateSlotContext.Provider>
  );
}

export function DocumentStateSlotHost() {
  return <SlotHost which="element" className="flex min-w-0 items-center" />;
}

export function DocumentLeadingSlotHost() {
  return (
    <SlotHost
      which="leading"
      dataLeadingSlot
      className="peer flex shrink-0 items-center gap-0.5 empty:hidden"
    />
  );
}

export function DocumentToolbarSlotHost() {
  return <SlotHost which="toolbar" className="flex min-w-0 flex-1 items-center gap-2" />;
}

export function DocumentOverlaySlotHost() {
  return (
    <SlotHost
      which="overlay"
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
    />
  );
}

function SlotHost({
  which,
  className,
  dataLeadingSlot,
}: {
  which: "element" | "leading" | "toolbar" | "overlay";
  className: string;
  dataLeadingSlot?: boolean;
}) {
  const slot = useContext(DocumentStateSlotContext);
  const set =
    which === "element"
      ? slot?.setElement
      : which === "leading"
        ? slot?.setLeading
        : which === "toolbar"
          ? slot?.setToolbar
          : slot?.setOverlay;
  const [node, setNode] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!set || !node) return;
    set(node);
    return () => set((current) => (current === node ? null : current));
  }, [node, set]);
  if (!set) return null;
  return (
    <div ref={setNode} data-leading-slot={dataLeadingSlot ? "" : undefined} className={className} />
  );
}

export function DocumentStatePortal({ children }: { children: ReactNode }) {
  const element = useContext(DocumentStateSlotContext)?.element;
  return element ? createPortal(children, element) : children;
}

export function DocumentToolbarLeadingPortal({ children }: { children: ReactNode }) {
  const leading = useContext(DocumentStateSlotContext)?.leading;
  return leading ? createPortal(children, leading) : null;
}

export function useToolbarTaken(): boolean {
  return useContext(DocumentStateSlotContext)?.toolbarTone != null;
}

export function useToolbarTone(): DocumentToolbarTone | null {
  return useContext(DocumentStateSlotContext)?.toolbarTone ?? null;
}

export function DocumentToolbarPortal({
  children,
  tone = "default",
}: {
  children: ReactNode;
  tone?: DocumentToolbarTone;
}) {
  const slot = useContext(DocumentStateSlotContext);
  const setToolbarTone = slot?.setToolbarTone;
  useLayoutEffect(() => {
    if (!setToolbarTone) return;
    setToolbarTone(tone);
    return () => setToolbarTone((current) => (current === tone ? null : current));
  }, [setToolbarTone, tone]);
  return slot?.toolbar ? createPortal(children, slot.toolbar) : null;
}

export function DocumentOverlayPortal({ children }: { children: ReactNode }) {
  const overlay = useContext(DocumentStateSlotContext)?.overlay;
  return overlay ? createPortal(children, overlay) : null;
}
