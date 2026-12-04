import {
  type DroppedRecord,
  deleteHides,
  deleteStands,
  LIVE,
  TreeWriter,
  takeBackAll,
  type View,
} from "@meridian/project-tree";
import type { TreeListSession } from "@/core/tree-list/tree-list-session";

export type TreeGesture = "create" | "rename" | "move" | "delete" | "restore";

export type Was = {
  name: string;
  kind: "folder" | "document";
  folder: string | null;
  parent: string;
  after: readonly string[];
};

export type TreeStep = {
  gesture: TreeGesture;
  was: ReadonlyMap<string, Was>;
  records: readonly string[];
  draft: string | null;
  nodes: readonly string[];
  ended?: () => void;
  rested?: () => void;
};

export type Bounce = {
  record: DroppedRecord["record"];
  typed: string | null;
  made?: Was;
};

export type UndoOutcome =
  | {
      kind: "undone";
      nodes: readonly string[];
    }
  | { kind: "nothing" };

const stacks = new WeakMap<TreeListSession, TreeStep[]>();
const notices = new WeakMap<TreeListSession, TreeStep>();
const bounces = new WeakMap<TreeListSession, readonly Bounce[]>();
const listeners = new Set<() => void>();
let revision = 0;

export const treeNoticeRevision = () => revision;

export function treeNotice(session: TreeListSession | null): TreeStep | null {
  const notice = (session && notices.get(session)) ?? null;
  return session && notice && rests(session, notice) ? null : notice;
}

export function subscribeTreeNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed() {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

function show(session: TreeListSession, notice: TreeStep | null) {
  if (notice === (notices.get(session) ?? null)) return;
  if (notice) notices.set(session, notice);
  else notices.delete(session);
  changed();
}

export function treeBounces(session: TreeListSession | null): readonly Bounce[] {
  return (session && bounces.get(session)) ?? [];
}

export function addBounces(session: TreeListSession, added: readonly Bounce[]): void {
  if (added.length === 0) return;
  bounces.set(session, [...treeBounces(session), ...added]);
  changed();
}

function actedIn(session: TreeListSession) {
  if (bounces.delete(session)) changed();
}

export function endTreeNotice(session: TreeListSession): void {
  actedIn(session);
  show(session, null);
}

function endStepNotice(session: TreeListSession, step: TreeStep) {
  if (notices.get(session) === step) show(session, null);
}

function stackOf(session: TreeListSession): TreeStep[] {
  let stack = stacks.get(session);
  if (!stack) {
    stack = [];
    stacks.set(session, stack);
  }
  return stack;
}

export function rememberTreeStep(session: TreeListSession, step: TreeStep): void {
  if (step.records.length === 0) return;
  if (step.gesture !== "restore") stackOf(session).push(step);
  actedIn(session);
  show(session, step.gesture === "create" ? null : step);
}

export async function undoLatest(
  session: TreeListSession,
  view: View,
  actor: string,
): Promise<UndoOutcome> {
  if (session.getSnapshot().readOnly) return { kind: "nothing" };
  actedIn(session);
  show(session, null);
  return takeLatest(session, view, actor);
}

async function takeLatest(
  session: TreeListSession,
  view: View,
  actor: string,
): Promise<UndoOutcome> {
  const stack = stackOf(session);
  for (let at = stack.length - 1; at >= 0; at -= 1) {
    const step = stack[at] as TreeStep;
    if (step.draft !== view.draft) continue;
    if (rests(session, step)) continue;
    stack.splice(at, 1);
    const undone = takeBack(session, step, view, actor);
    if (undone) {
      step.ended?.();
      return { kind: "undone", nodes: step.nodes };
    }
    step.ended?.();
  }
  return { kind: "nothing" };
}

export async function undoStep(
  session: TreeListSession,
  step: TreeStep,
  actor: string,
): Promise<boolean> {
  if (session.getSnapshot().readOnly) return false;
  if (step.gesture === "restore") {
    if (notices.get(session) !== step) return false;
  } else {
    const stack = stackOf(session);
    const at = stack.indexOf(step);
    if (at < 0 || rests(session, step)) return false;
    stack.splice(at, 1);
  }
  actedIn(session);
  show(session, null);
  const view = step.draft === null ? LIVE : { draft: step.draft };
  const undone = takeBack(session, step, view, actor);
  if (undone) {
    step.ended?.();
    show(session, null);
    return true;
  }
  step.ended?.();
  return false;
}

function rests(session: TreeListSession, step: TreeStep): boolean {
  if (step.gesture !== "delete") return false;
  const view: View = step.draft === null ? LIVE : { draft: step.draft };
  const writer = writerOf(session, view);
  return (
    step.records.some((record) => deleteStands(writer, view, record)) &&
    !step.records.some((record) => deleteHides(writer, view, record))
  );
}

export function endWhenRestored(session: TreeListSession, step: TreeStep): () => void {
  const view: View = step.draft === null ? LIVE : { draft: step.draft };
  let resting = rests(session, step);
  const stop = session.subscribe(() => {
    const writer = writerOf(session, view);
    if (step.records.some((record) => deleteStands(writer, view, record))) {
      if (rests(session, step) === resting) return;
      resting = !resting;
      if (resting) step.rested?.();
      changed();
      return;
    }
    stop();
    const stack = stackOf(session);
    const at = stack.indexOf(step);
    if (at < 0) return;
    stack.splice(at, 1);
    endStepNotice(session, step);
    step.ended?.();
  });
  return stop;
}

function writerOf(session: TreeListSession, view: View) {
  const { doc } = session.getSnapshot();
  return new TreeWriter(doc, "local", (asked) =>
    asked.draft === null
      ? session.replay(LIVE)
      : asked.draft === view.draft
        ? session.replay(asked)
        : null,
  );
}

function takeBack(session: TreeListSession, step: TreeStep, view: View, actor: string): boolean {
  const writer = writerOf(session, view);
  const walked = takeBackAll(
    writer,
    actor,
    [...step.records].reverse().map((id) => ({ id, view })),
  );
  return [...walked.values()].some((back) => typeof back !== "string");
}
