import {
  blockOfText,
  type DocChange,
  type Edit,
  putBackValues,
  type RoomDocs,
  readOf,
  STRUCTURE_KEY,
  type TextDocKey,
  UNTRACKED_ORIGIN,
  valuesOf,
} from "@meridian/document-model";
import { Cursor, type LoroDoc, UndoManager } from "loro-crdt";
import type { EditorState } from "prosemirror-state";
import { type SelectionCursors, selectionCursors } from "./cursors.js";

/**
 * Every local writer of a copy with an `UndoHistory` that isn't the editor's own tracked write
 * commits under `UNTRACKED_ORIGIN`, or its commit lands in the Undo stack of the doc it wrote.
 */
export { UNTRACKED_ORIGIN };

const GROUP_MS = 500;
const DEPTH = 500;

type End = "anchor" | "head";
type Tag = { step: number; ends: End[] };
type Step = {
  id: number;
  edit: Edit;
  selection: SelectionCursors;
  at: number;
  composition: string | null;
  outside?: OutsideStep;
};
export type OutsideStep = { undo: () => void; redo: () => void };
type Watched = { manager: UndoManager; doc: LoroDoc };

export interface HistoryRun {
  changes: DocChange[];
  selection: SelectionCursors | null;
}

/**
 * The editor's Ctrl+Z over a copy (design §6, "Ctrl+Z is Loro's, grouped by us"). Text is undone
 * by one Loro `UndoManager` per text doc this copy changes: it keeps each inverse as positions
 * carried through every edit since, so chains of dependent steps undo and redo exactly, and it
 * records only this peer's commits, so Ctrl+Z never takes back a peer's or the model's edit. A
 * step is one or more items on each manager it touched, tagged with the step; Undo runs exactly
 * those managers until their top item is another step's. Structure values are the step's own
 * (the structure doc has no manager), put back by `putBackValues`. Every step runs, whatever was
 * written since (design §2, "An Undo always runs"). A write that sets structure is a step of its
 * own, so typing either side of an Enter is not kept with it; the one exception is typing
 * into an empty paragraph, whose structure write only stores the paragraph (design §1): it joins
 * as typing, so the burst it starts is one step.
 *
 * Every tracked write goes `beforeWrite` → the write's commits → `record` (the binding's plugin
 * does this). A manager is created when the doc is first written (`RoomDocs.beforeTextWrite`);
 * `destroy()` frees them all, and must run before the docs are freed.
 */
export class UndoHistory {
  private readonly watched = new Map<TextDocKey, Watched>();
  private readonly grouped = new Set<TextDocKey>();
  private readonly undoSteps: Step[] = [];
  private readonly redoSteps: Step[] = [];
  private open: Step | null = null;
  private tag: { step: number; selection: SelectionCursors } | null = null;
  private readonly popped = new Map<End, Uint8Array>();
  private pushed: Cursor[] = [];
  private ids = 0;
  private joining = false;
  private readonly now: () => number;
  private readonly stopWatching: () => void;

  constructor(
    private readonly docs: RoomDocs,
    options: { now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.stopWatching = docs.beforeTextWrite((id, doc) => this.watch(id, doc));
  }

  beforeWrite(
    state: EditorState | null,
    {
      joins,
      composition = null,
      appended = false,
    }: { joins: boolean; composition?: string | null; appended?: boolean },
  ): void {
    this.joining = joins;
    const now = this.now();
    let step = this.open;
    // Appended transactions belong to the edit that triggered them, even when that edit closed
    // its step on a structural change.
    if (appended && !step && this.undoSteps.length > 0) {
      const last = this.undoSteps[this.undoSteps.length - 1];
      if (last && !last.outside) {
        step = last;
        this.open = step;
        // A reopened structural step must close again after recording the appended write.
        this.joining = false;
      }
    }
    const sameComposition =
      composition !== null && step !== null && step.composition === composition;
    if (!step || (!appended && !sameComposition && (!joins || now - step.at >= GROUP_MS))) {
      this.endStep();
      step = {
        id: ++this.ids,
        edit: { values: new Map(), texts: new Map(), read: new Map() },
        selection: state ? selectionCursors(this.docs, state) : { anchor: null, head: null },
        at: now,
        composition,
      };
      this.open = step;
    } else {
      step.composition = composition;
    }
    this.tag = { step: step.id, selection: step.selection };
  }

  pushOutside(outside: OutsideStep): void {
    this.endStep();
    this.undoSteps.push({
      id: ++this.ids,
      edit: { values: new Map(), texts: new Map(), read: new Map() },
      selection: { anchor: null, head: null },
      at: this.now(),
      composition: null,
      outside,
    });
    if (this.undoSteps.length > DEPTH) this.forget(this.undoSteps.shift() as Step);
    this.clearRedo();
  }

  removeOutside(outside: OutsideStep): void {
    for (const list of [this.undoSteps, this.redoSteps]) {
      const at = list.findIndex((step) => step.outside === outside);
      if (at >= 0) list.splice(at, 1);
    }
  }

  restoreOutside(outside: OutsideStep): void {
    const at = this.redoSteps.findIndex((step) => step.outside === outside);
    if (at < 0) return;
    const [step] = this.redoSteps.splice(at, 1);
    if (step) this.undoSteps.push(step);
  }

  record(changes: readonly DocChange[]): void {
    const step = this.open;
    this.tag = null;
    if (!step || changes.length === 0) return;
    const { edit } = step;
    const fresh = edit.texts.size === 0 && edit.values.size === 0;
    for (const { key, doc, before, after } of changes) {
      if (key === STRUCTURE_KEY) {
        valuesOf(doc, before, after, edit.values);
        continue;
      }
      const span = edit.texts.get(key);
      if (span) span.after = after;
      else edit.texts.set(key, { before, after });
    }
    if (fresh) {
      this.undoSteps.push(step);
      this.clearRedo();
      if (this.undoSteps.length > DEPTH) this.forget(this.undoSteps.shift() as Step);
    }
    readOf(this.docs, edit, edit.read);
    step.at = this.now();
    if (edit.values.size > 0 && !this.joining) this.endStep();
  }

  endStep(): void {
    const step = this.open;
    if (!step) return;
    this.open = null;
    for (const key of this.grouped) this.watched.get(key)?.manager.groupEnd();
    this.grouped.clear();
  }

  canUndo(): boolean {
    return this.undoSteps.length > 0;
  }

  canRedo(): boolean {
    return this.redoSteps.length > 0;
  }

  undo(state: EditorState): HistoryRun | null {
    return this.run("undo", state);
  }

  redo(state: EditorState): HistoryRun | null {
    return this.run("redo", state);
  }

  destroy(): void {
    this.stopWatching();
    this.freePushed();
    this.grouped.clear();
    for (const { manager } of this.watched.values()) manager.free();
    this.watched.clear();
    this.undoSteps.length = 0;
    this.redoSteps.length = 0;
    this.open = null;
  }

  private run(direction: "undo" | "redo", state: EditorState): HistoryRun | null {
    this.endStep();
    const [from, to] =
      direction === "undo" ? [this.undoSteps, this.redoSteps] : [this.redoSteps, this.undoSteps];
    if (from.length === 0) return null;
    const now = selectionCursors(this.docs, state);
    for (let step = from.pop(); step; step = from.pop()) {
      if (step.outside) {
        to.push(step);
        if (direction === "undo") step.outside.undo();
        else step.outside.redo();
        return { changes: [], selection: null };
      }
      const top = (key: TextDocKey) => {
        const manager = this.watched.get(key)?.manager;
        return (direction === "undo" ? manager?.topUndoValue() : manager?.topRedoValue()) as
          | Tag
          | undefined;
      };
      this.tag = { step: step.id, selection: now };
      this.popped.clear();
      const changes: DocChange[] = [];
      const inserted = new Set<TextDocKey>();
      for (const key of step.edit.texts.keys()) {
        const { manager, doc } = this.watched.get(key) as Watched;
        const before = doc.frontiers();
        while (top(key)?.step === step.id) {
          if (direction === "undo") manager.undo();
          else manager.redo();
        }
        const after = doc.frontiers();
        step.edit.texts.set(key, { before, after });
        if (doc.cmpFrontiers(before, after) !== 0) changes.push({ key, doc, before, after });
        const diff = doc.diff(before, after, false).find(([, d]) => d.type === "text")?.[1];
        if (diff?.type === "text" && diff.diff.some((op) => op.insert != null)) inserted.add(key);
      }
      this.tag = null;
      const back = putBackValues(this.docs, step.edit.values, { read: step.edit.read, inserted });
      step.edit.values = back.values;
      changes.push(...back.changes);
      if (changes.length === 0) continue;
      const selection = this.restored(step.selection);
      step.selection = now;
      to.push(step);
      return { changes, selection };
    }
    return { changes: [], selection: null };
  }

  private forget(step: Step): void {
    const kept = (key: TextDocKey) =>
      [this.undoSteps, this.redoSteps].some((list) => list.some(({ edit }) => edit.texts.has(key)));
    for (const key of step.edit.texts.keys()) if (!kept(key)) this.restart(key);
  }

  private restart(key: TextDocKey): void {
    const watched = this.watched.get(key);
    if (!watched) return;
    this.grouped.delete(key);
    watched.manager.free();
    watched.manager = this.manager(key, watched.doc);
  }

  private restored(selection: SelectionCursors): SelectionCursors {
    const end = (name: End) => {
      const at = selection[name];
      const cursor = this.popped.get(name);
      return at && cursor ? { ...at, cursor } : at;
    };
    return { anchor: end("anchor"), head: end("head") };
  }

  private freePushed(): void {
    for (const cursor of this.pushed) cursor.free();
    this.pushed = [];
  }

  private clearRedo(): void {
    if (this.redoSteps.length === 0) return;
    this.redoSteps.length = 0;
    for (const { manager } of this.watched.values()) manager.clearRedo();
  }

  private watch(key: TextDocKey, doc: LoroDoc): void {
    let watched = this.watched.get(key);
    if (!watched) {
      watched = { manager: this.manager(key, doc), doc };
      this.watched.set(key, watched);
    }
    // Start the Loro group before the step's first commit so every commit in the step (including a
    // composition that is later cancelled back to empty) merges into one undo item.
    if (this.tag && this.open && !this.grouped.has(key)) {
      watched.manager.groupStart();
      this.grouped.add(key);
    }
  }

  private manager(key: TextDocKey, doc: LoroDoc): UndoManager {
    return new UndoManager(doc, {
      mergeInterval: 0,
      // The history keeps steps, not items (`DEPTH`): Loro would drop the oldest item of a step.
      maxUndoSteps: Number.POSITIVE_INFINITY,
      excludeOriginPrefixes: [UNTRACKED_ORIGIN],
      // Loro keeps the cursors an item is pushed with and hands them back moved through its
      // inverse, so a selection over deleted text covers the text the Undo puts back.
      onPush: () => {
        const tag = this.tag;
        // A commit with no step's tag and not UNTRACKED_ORIGIN would sit on top of this doc's
        // undo stack and make Ctrl+Z skip everything older on it. Always a missing origin.
        if (!tag && typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
          throw new Error("Local commit without a history step tag or UNTRACKED_ORIGIN");
        }
        const ends: End[] = [];
        const cursors: Cursor[] = [];
        for (const name of ["anchor", "head"] as const) {
          const at = tag?.selection[name];
          if (at?.block !== blockOfText(key)) continue;
          ends.push(name);
          cursors.push(Cursor.decode(at.cursor));
        }
        // Loro copies these once this callback returns, so the next push frees them.
        this.freePushed();
        this.pushed = cursors;
        return { value: tag ? ({ step: tag.step, ends } satisfies Tag) : null, cursors };
      },
      onPop: (_isUndo, { value, cursors }) => {
        const ends = (value as Tag | null)?.ends ?? [];
        cursors.forEach((cursor, i) => {
          const name = ends[i];
          if (name) this.popped.set(name, cursor.encode());
          cursor.free();
        });
      },
    });
  }
}
