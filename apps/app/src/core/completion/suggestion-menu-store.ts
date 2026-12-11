export type InternalSuggestionSessionId = string;
export type InternalSuggestionGeneration = Readonly<{
  sessionId: InternalSuggestionSessionId;
  generation: number;
}>;
export type SuggestionSelectionPolicy = "reset" | "preserve-active";
export type SuggestionChoiceAction = "enter" | "tab";
export type SuggestionKey = "ArrowDown" | "ArrowUp" | "Home" | "End" | "Enter" | "Tab";
export type SuggestionKeyBindings = Readonly<Partial<Record<SuggestionKey, () => boolean>>>;

export type SuggestionRetreat = {
  dismiss: () => void;
};

export type SuggestionHostLease = {
  release: () => void;
};

export type SuggestionHost = {
  register: (input: {
    id: string;
    bindings: SuggestionKeyBindings;
    retreat: SuggestionRetreat;
  }) => SuggestionHostLease;
};

export type SuggestionMenuSnapshot<TItem, TMeta = null> = {
  open: boolean;
  items: readonly TItem[];
  activeId: string | null;
  activeIndex: number;
  query: string;
  anchorRect: (() => DOMRect | null) | null;
  label: string;
  meta: TMeta | null;
};

export type InternalSuggestionSession<TItem, TMeta = null> = {
  items: readonly TItem[];
  rowId: (item: TItem) => string;
  query: string;
  anchorRect: () => DOMRect | null;
  label: string;
  meta: TMeta;
  choose: (item: TItem, action: SuggestionChoiceAction) => void;
  defaultActive?: (item: TItem) => boolean;
  keepOpenWhenEmpty?: boolean;
  dismiss: () => void;
};

export type SuggestionMenu<TItem, TMeta = null> = {
  subscribe: (listener: () => void) => () => void;
  snapshot: () => SuggestionMenuSnapshot<TItem, TMeta>;
  setActiveId: (rowId: string) => void;
  setActiveIndex: (index: number) => void;
  move: (delta: number) => boolean;
  moveTo: (edge: "first" | "last") => boolean;
  choose: (index: number, action?: SuggestionChoiceAction) => boolean;
  chooseActive: (action?: SuggestionChoiceAction) => boolean;
  dismiss: () => void;
};

export type InternalSuggestionLifecycle<TItem, TMeta = null> = {
  open: (session: InternalSuggestionSession<TItem, TMeta>) => InternalSuggestionGeneration;
  nextGeneration: (sessionId: InternalSuggestionSessionId) => InternalSuggestionGeneration | null;
  update: (
    identity: InternalSuggestionGeneration,
    session: InternalSuggestionSession<TItem, TMeta>,
    selection: SuggestionSelectionPolicy,
  ) => boolean;
  close: (identity: InternalSuggestionGeneration) => boolean;
};

let nextSuggestionSession = 0;

const CLOSED = Object.freeze({
  open: false,
  items: Object.freeze([]),
  activeId: null,
  activeIndex: 0,
  query: "",
  anchorRect: null,
  label: "",
  meta: null,
});

export function closedSuggestionMenu<TItem, TMeta = null>(): SuggestionMenuSnapshot<TItem, TMeta> {
  return CLOSED as SuggestionMenuSnapshot<TItem, TMeta>;
}

const sameIdentity = (
  left: InternalSuggestionGeneration | null,
  right: InternalSuggestionGeneration | null,
) =>
  left !== null &&
  right !== null &&
  left.sessionId === right.sessionId &&
  left.generation === right.generation;

export function createInternalSuggestionLifecycle<TItem, TMeta = null>(): {
  menu: SuggestionMenu<TItem, TMeta>;
  lifecycle: InternalSuggestionLifecycle<TItem, TMeta>;
} {
  const listeners = new Set<() => void>();
  let session: InternalSuggestionSession<TItem, TMeta> | null = null;
  let activeId: string | null = null;
  // Only a highlight the writer moved survives a list update; otherwise it follows the top row.
  let writerMoved = false;
  let snapshot: SuggestionMenuSnapshot<TItem, TMeta> = closedSuggestionMenu();
  let projectedIdentity: InternalSuggestionGeneration | null = null;
  const transitions: Array<() => void> = [];
  let publishing = false;

  const indexOf = (rowId: string | null) =>
    rowId === null || !session
      ? -1
      : session.items.findIndex((item) => session?.rowId(item) === rowId);

  const firstActiveId = () => {
    const count = session?.items.length ?? 0;
    for (let index = 0; index < count; index += 1) {
      const item = session?.items[index];
      if (item !== undefined && (session?.defaultActive?.(item) ?? true))
        return session?.rowId(item) ?? null;
    }
    return null;
  };

  const publishSnapshot = () => {
    snapshot = session
      ? {
          open: session.items.length > 0 || session.keepOpenWhenEmpty === true,
          items: session.items,
          activeId,
          activeIndex: indexOf(activeId),
          query: session.query,
          anchorRect: session.anchorRect,
          label: session.label,
          meta: session.meta,
        }
      : closedSuggestionMenu();
  };
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const publish = () => {
    publishSnapshot();
    notify();
  };

  const enqueue = (transition: () => void) => {
    transitions.push(transition);
    if (publishing) return;
    publishing = true;
    try {
      while (transitions.length > 0) transitions.shift()?.();
    } finally {
      publishing = false;
    }
  };

  const menu: SuggestionMenu<TItem, TMeta> = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => snapshot,
    setActiveId(rowId) {
      if (rowId === activeId || indexOf(rowId) < 0) return;
      activeId = rowId;
      writerMoved = true;
      publish();
    },
    setActiveIndex(index) {
      const item = session?.items[index];
      if (item === undefined) return;
      menu.setActiveId(session?.rowId(item) ?? "");
    },
    move(delta) {
      const count = session?.items.length ?? 0;
      if (count === 0) return false;
      const candidate = (((indexOf(activeId) + delta) % count) + count) % count;
      const item = session?.items[candidate];
      if (item === undefined) return false;
      activeId = session?.rowId(item) ?? null;
      writerMoved = true;
      publish();
      return true;
    },
    moveTo(edge) {
      const count = session?.items.length ?? 0;
      if (count === 0) return false;
      const item = session?.items[edge === "first" ? 0 : count - 1];
      if (item === undefined) return false;
      activeId = session?.rowId(item) ?? null;
      writerMoved = true;
      publish();
      return true;
    },
    choose(index, action = "enter") {
      const item = session?.items[index];
      if (!session || item === undefined) return false;
      session.choose(item, action);
      return true;
    },
    chooseActive(action = "enter") {
      return menu.choose(indexOf(activeId), action);
    },
    dismiss() {
      session?.dismiss();
    },
  };

  const lifecycle: InternalSuggestionLifecycle<TItem, TMeta> = {
    open(next) {
      const opened = Object.freeze({
        sessionId: `suggestion-${++nextSuggestionSession}`,
        generation: 0,
      });
      projectedIdentity = opened;
      enqueue(() => {
        session = next;
        activeId = firstActiveId();
        writerMoved = false;
        publish();
      });
      return opened;
    },
    nextGeneration(sessionId) {
      if (!projectedIdentity || projectedIdentity.sessionId !== sessionId) return null;
      const advanced = Object.freeze({
        sessionId,
        generation: projectedIdentity.generation + 1,
      });
      projectedIdentity = advanced;
      return advanced;
    },
    update(candidate, next, selection) {
      if (!sameIdentity(candidate, projectedIdentity)) {
        return false;
      }
      enqueue(() => {
        const previousActiveId = activeId;
        session = next;
        const keep =
          selection === "preserve-active" && writerMoved && indexOf(previousActiveId) >= 0;
        activeId = keep ? previousActiveId : firstActiveId();
        if (!keep) writerMoved = false;
        publish();
      });
      return true;
    },
    close(candidate) {
      if (!sameIdentity(candidate, projectedIdentity)) return false;
      projectedIdentity = null;
      enqueue(() => {
        session = null;
        activeId = null;
        writerMoved = false;
        publish();
      });
      return true;
    },
  };

  return { menu, lifecycle };
}
