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

type Slot = {
  element: HTMLElement | null;
  setElement: Dispatch<SetStateAction<HTMLElement | null>>;
  leading: HTMLElement | null;
  setLeading: Dispatch<SetStateAction<HTMLElement | null>>;
  bottomNotice: HTMLElement | null;
  setBottomNotice: Dispatch<SetStateAction<HTMLElement | null>>;
  bottomDock: HTMLElement | null;
  setBottomDock: Dispatch<SetStateAction<HTMLElement | null>>;
  bottomDockCount: number;
  setBottomDockCount: Dispatch<SetStateAction<number>>;
  subheader: HTMLElement | null;
  setSubheader: Dispatch<SetStateAction<HTMLElement | null>>;
};

const DocumentStateSlotContext = createContext<Slot | null>(null);

export function DocumentStateSlotProvider({ children }: { children: ReactNode }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [leading, setLeading] = useState<HTMLElement | null>(null);
  const [bottomNotice, setBottomNotice] = useState<HTMLElement | null>(null);
  const [bottomDock, setBottomDock] = useState<HTMLElement | null>(null);
  const [bottomDockCount, setBottomDockCount] = useState(0);
  const [subheader, setSubheader] = useState<HTMLElement | null>(null);
  return (
    <DocumentStateSlotContext.Provider
      value={{
        element,
        setElement,
        leading,
        setLeading,
        bottomNotice,
        setBottomNotice,
        bottomDock,
        setBottomDock,
        bottomDockCount,
        setBottomDockCount,
        subheader,
        setSubheader,
      }}
    >
      {children}
    </DocumentStateSlotContext.Provider>
  );
}

export function DocumentStateSlotHost() {
  return (
    <SlotHost
      which="element"
      className="flex min-w-0 shrink-0 flex-nowrap items-center gap-1 empty:hidden"
    />
  );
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

export function DocumentBottomNoticeSlotHost() {
  return <SlotHost which="bottomNotice" className="contents" />;
}

export function DocumentBottomDockSlotHost() {
  return <SlotHost which="bottomDock" className="flex max-w-full justify-center empty:hidden" />;
}

export function DocumentSubheaderSlotHost() {
  return <SlotHost which="subheader" className="shrink-0 empty:hidden" />;
}

function SlotHost({
  which,
  className,
  dataLeadingSlot,
}: {
  which: "element" | "leading" | "bottomNotice" | "bottomDock" | "subheader";
  className: string;
  dataLeadingSlot?: boolean;
}) {
  const slot = useContext(DocumentStateSlotContext);
  const set =
    which === "element"
      ? slot?.setElement
      : which === "leading"
        ? slot?.setLeading
        : which === "bottomNotice"
          ? slot?.setBottomNotice
          : which === "bottomDock"
            ? slot?.setBottomDock
            : slot?.setSubheader;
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

export function useHasDocumentStateSlot(): boolean {
  return useContext(DocumentStateSlotContext) !== null;
}

export function DocumentStatePortal({ children }: { children: ReactNode }) {
  const element = useContext(DocumentStateSlotContext)?.element;
  return element ? createPortal(children, element) : children;
}

export function DocumentToolbarLeadingPortal({ children }: { children: ReactNode }) {
  const leading = useContext(DocumentStateSlotContext)?.leading;
  return leading ? createPortal(children, leading) : null;
}

export function DocumentBottomNoticePortal({ children }: { children: ReactNode }) {
  const bottomNotice = useContext(DocumentStateSlotContext)?.bottomNotice;
  return bottomNotice ? createPortal(children, bottomNotice) : null;
}

export function useBottomDockMounted(): boolean {
  return (useContext(DocumentStateSlotContext)?.bottomDockCount ?? 0) > 0;
}

export function DocumentBottomDockPortal({ children }: { children: ReactNode }) {
  const slot = useContext(DocumentStateSlotContext);
  const setBottomDockCount = slot?.setBottomDockCount;
  useLayoutEffect(() => {
    if (!setBottomDockCount) return;
    setBottomDockCount((count) => count + 1);
    return () => setBottomDockCount((count) => Math.max(0, count - 1));
  }, [setBottomDockCount]);
  return slot?.bottomDock ? createPortal(children, slot.bottomDock) : null;
}

export function DocumentSubheaderPortal({ children }: { children: ReactNode }) {
  const subheader = useContext(DocumentStateSlotContext)?.subheader;
  return subheader ? createPortal(children, subheader) : null;
}
