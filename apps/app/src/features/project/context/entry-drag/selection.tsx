import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import { type DragEntry, type EntryRef, entryKey } from "./entry";

export type SelectionGrant = "move" | "delete" | "restore";

export type EntryList = "project" | "account";

export type SelectionGroup = {
  entries: DragEntry[];
  grants: SelectionGrant[];
  crossesLists: boolean;
};

export type SelectionSource = {
  order(): readonly string[];
  entry(key: string): { entry: DragEntry; active: boolean } | null;
  grant(
    key: string,
  ): { entry: DragEntry; grants: readonly SelectionGrant[]; list: EntryList } | null;
  openKey?(): string | null;
  scrollTo?(key: string): void;
  container?(): HTMLElement | null;
};

export type SelectionRun = "single" | "start" | "middle" | "end";

export type EntrySelection = {
  draggable: boolean;
  isSelected(key: string): boolean;
  runOf(key: string): SelectionRun | undefined;
  click(entry: DragEntry, event: MouseEvent | KeyboardEvent): boolean;
  dragged(entry: DragEntry): DragEntry[];
  group(entry: DragEntry): SelectionGroup | null;
  pick(entry: DragEntry): void;
  replace(keys: readonly string[]): void;
  clear(): void;
  focus(): void;
  /**
   * Soon after `focus`, puts focus back on the first selected row on screen when it was lost or
   * sits on another selected row or where `focus` waited for one. Moved and copied rows arrive in their folder over several commits, and a
   * keyed reorder moves a focused row's node, which blurs it without remounting it.
   */
  settleFocus(): void;
  registerSource(source: SelectionSource): () => void;
  root: RefObject<HTMLDivElement | null>;
};

const KEY_ATTRIBUTE = "data-entry-key";
const RUN_ATTRIBUTE = "data-selection-run";
const FOCUS_RECLAIM_MS = 2000;

const departures = new Set<(keys: ReadonlySet<string>) => void>();

export function leaveSelections(refs: readonly EntryRef[]) {
  const keys = new Set(refs.map(entryKey));
  for (const leave of departures) leave(keys);
}

function orderedSources(sources: ReadonlySet<SelectionSource>): SelectionSource[] {
  const list = [...sources];
  if (list.length <= 1) return list;
  return list.sort((a, b) => {
    const elA = a.container?.();
    const elB = b.container?.();
    if (!elA || !elB || elA === elB) return 0;
    const pos = elA.compareDocumentPosition(elB);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });
}

export function useEntrySelection(): EntrySelection {
  const [explicit, setExplicit] = useState<ReadonlySet<string> | null>(null);
  const [sourceVersion, setSourceVersion] = useState(0);
  const anchor = useRef<string | null>(null);
  const sources = useRef(new Set<SelectionSource>());
  const renderedOrderKey = useRef("");
  const root = useRef<HTMLDivElement>(null);
  const focusUntil = useRef(0);
  const parked = useRef<HTMLElement | null>(null);
  const shown = useRef<ReadonlySet<string> | null>(null);
  shown.current = explicit;
  const settling = useRef(false);
  const draggable = usePhoneShell() !== true;

  const settleFocus = useCallback(() => {
    if (settling.current || Date.now() >= focusUntil.current) return;
    settling.current = true;
    requestAnimationFrame(() => {
      settling.current = false;
      const selected = shown.current;
      const rows = Array.from(
        root.current?.querySelectorAll<HTMLElement>(`[${KEY_ATTRIBUTE}]`) ?? [],
      ).filter((row) => selected?.has(row.getAttribute(KEY_ATTRIBUTE) ?? ""));
      const [first] = rows;
      const active = document.activeElement;
      const lost = active === null || active === document.body || active === parked.current;
      if (first && first !== active && (lost || rows.some((row) => row === active))) first.focus();
    });
  }, []);

  useLayoutEffect(() => {
    settleFocus();
  }, [explicit, settleFocus]);

  useEffect(() => {
    const leave = (keys: ReadonlySet<string>) => {
      if (anchor.current && keys.has(anchor.current)) anchor.current = null;
      setExplicit((previous) => {
        if (!previous) return previous;
        const next = new Set([...previous].filter((key) => !keys.has(key)));
        if (next.size === previous.size) return previous;
        return next.size > 0 ? next : null;
      });
    };
    departures.add(leave);
    return () => {
      departures.delete(leave);
    };
  }, []);

  const allOrder = useCallback((): string[] => {
    const keys: string[] = [];
    for (const source of orderedSources(sources.current)) {
      for (const key of source.order()) keys.push(key);
    }
    return keys;
  }, []);

  const registerSource = useCallback(
    (source: SelectionSource) => {
      sources.current.add(source);
      if (shown.current !== null) {
        const nextKey = allOrder().join("\0");
        if (nextKey !== renderedOrderKey.current) {
          renderedOrderKey.current = nextKey;
          setSourceVersion((version) => version + 1);
        }
      }
      return () => {
        sources.current.delete(source);
      };
    },
    [allOrder],
  );

  const openKey = useCallback((): string | null => {
    for (const source of sources.current) {
      const open = source.openKey?.();
      if (open) return open;
    }
    return null;
  }, []);

  return useMemo<EntrySelection>(() => {
    void sourceVersion;
    renderedOrderKey.current = explicit ? allOrder().join("\0") : "";
    const findEntry = (key: string) => {
      for (const source of sources.current) {
        const hit = source.entry(key);
        if (hit) return hit;
      }
      return undefined;
    };
    const findGrant = (key: string) => {
      for (const source of sources.current) {
        const hit = source.grant(key);
        if (hit) return hit;
      }
      return undefined;
    };
    const current = (): ReadonlySet<string> => {
      if (explicit) return explicit;
      const open = openKey();
      return new Set(open ? [open] : []);
    };
    const selectedRows = (entry: DragEntry) => {
      const selected = current();
      if (!selected.has(entryKey(entry.ref))) return null;
      return allOrder().flatMap((key) => {
        if (!selected.has(key)) return [];
        const row = findEntry(key);
        return row ? [row] : [];
      });
    };
    return {
      draggable,
      root,
      isSelected: (key) => explicit?.has(key) ?? false,
      runOf(key) {
        if (!explicit?.has(key)) return undefined;
        for (const source of sources.current) {
          const order = source.order();
          const index = order.indexOf(key);
          if (index < 0) continue;
          const above = index > 0 && explicit.has(order[index - 1] as string);
          const below = index + 1 < order.length && explicit.has(order[index + 1] as string);
          return above && below ? "middle" : above ? "end" : below ? "start" : "single";
        }
        return "single";
      },
      click(entry, event) {
        const key = entryKey(entry.ref);
        if (event.shiftKey) {
          const order = allOrder();
          const to = order.indexOf(key);
          let from = anchor.current ? order.indexOf(anchor.current) : -1;
          if (from < 0) {
            const open = openKey();
            from = open ? order.indexOf(open) : -1;
            if (from < 0) from = to;
            anchor.current = order[from] ?? key;
          }
          if (to >= 0) {
            const [start, end] = from < to ? [from, to] : [to, from];
            setExplicit(new Set(order.slice(start, end + 1)));
            return true;
          }
        }
        if (event.metaKey || event.ctrlKey) {
          anchor.current = key;
          setExplicit((previous) => {
            const open = openKey();
            const next = new Set(previous ?? (open ? [open] : []));
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
          return true;
        }
        anchor.current = key;
        setExplicit(null);
        return false;
      },
      dragged(entry) {
        return selectedRows(entry)?.map((row) => row.entry) ?? [entry];
      },
      group(entry) {
        const rows = selectedRows(entry);
        if (!rows || rows.length < 2) return null;
        const grantsOf = rows.map((row) => findGrant(entryKey(row.entry.ref)));
        return {
          entries: rows.map((row) => row.entry),
          grants: (["move", "delete", "restore"] as const).filter((grant) =>
            grantsOf.every((each) => each?.grants.includes(grant)),
          ),
          crossesLists: new Set(grantsOf.map((each) => each?.list)).size > 1,
        };
      },
      pick(entry) {
        const key = entryKey(entry.ref);
        if (current().has(key)) return;
        anchor.current = key;
        setExplicit(openKey() === key ? null : new Set([key]));
      },
      replace(keys) {
        setExplicit(keys.length > 0 ? new Set(keys) : null);
      },
      clear() {
        setExplicit(null);
      },
      focus() {
        const list = root.current;
        const rows = list?.querySelectorAll<HTMLElement>(`[${KEY_ATTRIBUTE}]`) ?? [];
        const selected = current();
        const first = Array.from(rows).find((row) =>
          selected.has(row.getAttribute(KEY_ATTRIBUTE) ?? ""),
        );
        if (!first) {
          for (const source of sources.current) {
            const offscreen = source.order().find((key) => selected.has(key));
            if (offscreen) {
              source.scrollTo?.(offscreen);
              break;
            }
          }
        }
        const target = first ?? rows[0];
        target?.focus();
        parked.current = first ? null : (target ?? null);
        focusUntil.current = Date.now() + FOCUS_RECLAIM_MS;
      },
      settleFocus,
      registerSource,
    };
    // `sourceVersion` is read via `sources.current` so a source mounting under an already-active
    // selection refreshes `runOf`.
  }, [explicit, sourceVersion, draggable, allOrder, openKey, settleFocus, registerSource]);
}

const SelectionContext = createContext<EntrySelection | null>(null);

export function selectRows(selection: EntrySelection | null, rows: readonly EntryRef[]) {
  if (rows.length > 0) selection?.replace(rows.map(entryKey));
}

export function useOptionalEntrySelection(): EntrySelection | null {
  return useContext(SelectionContext);
}

export function EntrySelectionProvider({
  selection,
  children,
}: {
  selection: EntrySelection;
  children: ReactNode;
}) {
  const onKeyDown = (event: KeyboardEvent) => {
    // A row's menu is portaled but still bubbles here; its Escape closes the menu, not the selection.
    if (event.key === "Escape" && selection.root.current?.contains(event.target as Node))
      selection.clear();
  };
  return (
    <SelectionContext.Provider value={selection}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape clears the selection made by the rows inside. */}
      <div
        ref={selection.root}
        className="contents"
        onKeyDown={onKeyDown}
        onBlur={selection.settleFocus}
      >
        {children}
      </div>
    </SelectionContext.Provider>
  );
}

export function useEntrySelectionRow(entry: DragEntry) {
  const selection = useContext(SelectionContext);
  const key = entryKey(entry.ref);
  const selected = selection?.isSelected(key) ?? false;
  const run = selection?.runOf(key);
  return {
    selection,
    selected,
    rowProps: {
      [KEY_ATTRIBUTE]: key,
      ...(run ? { [RUN_ATTRIBUTE]: run } : {}),
      "aria-pressed": selected || undefined,
    },
  };
}
