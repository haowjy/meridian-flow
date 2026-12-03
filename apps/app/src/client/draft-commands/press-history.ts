import { t } from "@lingui/core/macro";
import type { TreeListRef } from "@meridian/contracts/protocol";
import type { OutsideStep } from "@meridian/loro-prosemirror";
import { notifyFailure } from "@/components/app/failure-toast";
import { dropUndoStep, type PressStep, pushUndoStep } from "@/core/project-tree/tree-undo";
import type { TreeListSession } from "@/core/tree-list/tree-list-session";

export type Undone = { ok: boolean; told?: true };

type Seat = { push(): void; drop(): void };

export class PressEntry {
  private ended = false;
  private pending: Promise<Undone> | null = null;

  constructor(
    readonly id: string,
    private readonly unpress: () => Promise<Undone>,
    private readonly seat: Seat,
    private readonly over: () => void,
    private readonly changed: () => void,
  ) {
    seat.push();
  }

  get undoing(): boolean {
    return this.pending !== null;
  }

  undo(redo = false): Promise<Undone> {
    if (this.ended) return Promise.resolve({ ok: true });
    if (this.pending) return this.pending;
    const press = this.unpress().then((undone) => {
      this.pending = null;
      this.changed();
      if (undone.ok) this.end();
      else if (!undone.told)
        notifyFailure({
          key: `unpress:${this.id}`,
          title: redo ? t`Couldn't redo` : t`Couldn't undo`,
          brief: true,
        });
      return undone;
    });
    this.pending = press;
    this.changed();
    return press;
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.seat.drop();
    this.over();
  }
}

export type EditorHistory = {
  pushOutside(step: OutsideStep): void;
  removeOutside(step: OutsideStep): void;
  restoreOutside(step: OutsideStep): void;
};

export class EditorPressStep implements OutsideStep {
  private press: Promise<PressEntry | null> = Promise.resolve(null);
  private undone = false;

  constructor(
    private readonly histories: readonly EditorHistory[],
    private readonly again: (step: EditorPressStep) => void,
  ) {
    for (const history of histories) history.pushOutside(this);
  }

  pressing(press: Promise<PressEntry | null>): void {
    this.press = press;
    void press.then((entry) => {
      if (!entry) this.remove();
    });
  }

  undo(): void {
    this.undone = true;
    void this.press.then(async (entry) => {
      if (!entry) return;
      if ((await entry.undo()).ok) return;
      this.undone = false;
      for (const history of this.histories) history.restoreOutside(this);
    });
  }

  redo(): void {
    this.undone = false;
    this.again(this);
  }

  drop(): void {
    if (!this.undone) this.remove();
  }

  private remove(): void {
    for (const history of this.histories) history.removeOutside(this);
  }
}

export function rememberPress(
  owner: { presses: Set<PressEntry>; changed(): void },
  input: {
    id: string;
    undo(): Promise<Undone>;
    editor?: EditorPressStep;
    dropped(): void;
    nodes: readonly string[];
    lists: { acquire(list: TreeListRef): { session: TreeListSession; release(): void } } | null;
    placement: readonly { list: TreeListRef }[];
  },
): PressEntry {
  let seated: { session: TreeListSession; step: PressStep }[] = [];
  const entry = new PressEntry(
    input.id,
    input.undo,
    {
      push: () => {
        seated = input.placement.flatMap(({ list }) => {
          if (!input.lists) return [];
          const handle = input.lists.acquire(list);
          const step: PressStep = {
            kind: "press",
            nodes: input.nodes,
            undo: async () => (await entry.undo()).ok,
          };
          pushUndoStep(handle.session, step);
          handle.release();
          return [{ session: handle.session, step }];
        });
      },
      drop: () => {
        for (const { session, step } of seated) dropUndoStep(session, step);
        input.editor?.drop();
        input.dropped();
      },
    },
    () => {
      owner.presses.delete(entry);
      owner.changed();
    },
    owner.changed,
  );
  owner.presses.add(entry);
  owner.changed();
  return entry;
}
