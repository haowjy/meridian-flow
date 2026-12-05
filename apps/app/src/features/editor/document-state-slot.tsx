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
  leadingPresent: boolean;
  setLeadingPresent: Dispatch<SetStateAction<boolean>>;
  toolbar: HTMLElement | null;
  setToolbar: Dispatch<SetStateAction<HTMLElement | null>>;
  toolbarTone: DocumentToolbarTone | null;
  setToolbarTone: Dispatch<SetStateAction<DocumentToolbarTone | null>>;
};

const DocumentStateSlotContext = createContext<Slot | null>(null);

export function DocumentStateSlotProvider({ children }: { children: ReactNode }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [leading, setLeading] = useState<HTMLElement | null>(null);
  const [leadingPresent, setLeadingPresent] = useState(false);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const [toolbarTone, setToolbarTone] = useState<DocumentToolbarTone | null>(null);
  return (
    <DocumentStateSlotContext.Provider
      value={{
        element,
        setElement,
        leading,
        setLeading,
        leadingPresent,
        setLeadingPresent,
        toolbar,
        setToolbar,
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
  return <SlotHost which="leading" className="flex shrink-0 items-center gap-0.5" />;
}

export function DocumentToolbarSlotHost() {
  return <SlotHost which="toolbar" className="flex min-w-0 flex-1 items-center gap-2" />;
}

function SlotHost({
  which,
  className,
}: {
  which: "element" | "leading" | "toolbar";
  className: string;
}) {
  const slot = useContext(DocumentStateSlotContext);
  const set =
    which === "element"
      ? slot?.setElement
      : which === "leading"
        ? slot?.setLeading
        : slot?.setToolbar;
  const [node, setNode] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!set || !node) return;
    set(node);
    return () => set((current) => (current === node ? null : current));
  }, [node, set]);
  if (!set) return null;
  return <div ref={setNode} className={className} />;
}

export function DocumentStatePortal({ children }: { children: ReactNode }) {
  const element = useContext(DocumentStateSlotContext)?.element;
  return element ? createPortal(children, element) : children;
}

export function useLeadingPresent(): boolean {
  return useContext(DocumentStateSlotContext)?.leadingPresent ?? false;
}

export function DocumentToolbarLeadingPortal({ children }: { children: ReactNode }) {
  const slot = useContext(DocumentStateSlotContext);
  const setLeadingPresent = slot?.setLeadingPresent;
  useLayoutEffect(() => {
    if (!setLeadingPresent) return;
    setLeadingPresent(true);
    return () => setLeadingPresent(false);
  }, [setLeadingPresent]);
  return slot?.leading ? createPortal(children, slot.leading) : null;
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
