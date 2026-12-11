import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";

type HoverStore = {
  get: () => string | null;
  set: (key: string | null) => void;
  subscribe: (listener: () => void) => () => void;
};

function createHoverStore(): HoverStore {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next) => {
      if (current === next) return;
      current = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const AttachmentHoverContext = createContext<HoverStore | null>(null);

const subscribeNone = () => () => {};

export function AttachmentHoverProvider({ children }: { children: ReactNode }) {
  const store = useMemo(() => createHoverStore(), []);
  return (
    <AttachmentHoverContext.Provider value={store}>{children}</AttachmentHoverContext.Provider>
  );
}

export function useAttachmentHover(key: string | null): {
  highlighted: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
} {
  const store = useContext(AttachmentHoverContext);
  const highlighted = useSyncExternalStore(
    store ? store.subscribe : subscribeNone,
    () => Boolean(store && key && store.get() === key),
    () => false,
  );
  const onMouseEnter = useCallback(() => {
    if (store && key) store.set(key);
  }, [store, key]);
  const onMouseLeave = useCallback(() => {
    if (store && key && store.get() === key) store.set(null);
  }, [store, key]);

  return { highlighted, onMouseEnter, onMouseLeave };
}
