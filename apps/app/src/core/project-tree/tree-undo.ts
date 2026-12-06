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

export type GoneTreeEntry = {
  name: string;
  kind: "folder" | "document";
  parent: string;
  after: readonly string[];
};

type Records = {
  records: readonly string[];
  draft: string | null;
  nodes: readonly string[];
};

export type DeleteStep = Records & {
  kind: "delete";
  gone: ReadonlyMap<string, GoneTreeEntry>;
  onEnd?: () => void;
};

type TreeStep = (Records & { kind: "edit" }) | DeleteStep;

export type Bounce = {
  record: DroppedRecord["record"];
  typed: string | null;
  made?: GoneTreeEntry;
};

export type UndoOutcome =
  | {
      kind: "undone";
      nodes: readonly string[];
    }
  | { kind: "nothing" };

const stacks = new WeakMap<TreeListSession, TreeStep[]>();
const feedback = new WeakMap<TreeListSession, DeleteStep>();
const bounces = new WeakMap<TreeListSession, readonly Bounce[]>();
const listeners = new Set<() => void>();
let revision = 0;

export const treeFeedbackRevision = () => revision;

export function treeFeedback(session: TreeListSession | null): DeleteStep | null {
  const held = (session && feedback.get(session)) ?? null;
  return session && held && rests(session, held) ? null : held;
}

export function subscribeTreeFeedback(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed() {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

export function treeBounces(session: TreeListSession | null): readonly Bounce[] {
  return (session && bounces.get(session)) ?? [];
}

export function addBounces(session: TreeListSession, added: readonly Bounce[]): void {
  if (added.length === 0) return;
  bounces.set(session, [...treeBounces(session), ...added]);
  changed();
}

export function clearTreeFeedback(session: TreeListSession): void {
  replaceFeedback(session, null);
}

function replaceFeedback(session: TreeListSession, next: DeleteStep | null) {
  const hadBounces = bounces.delete(session);
  const previous = feedback.get(session) ?? null;
  if (next) feedback.set(session, next);
  else feedback.delete(session);
  if (hadBounces || previous !== next) changed();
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
  stackOf(session).push(step);
  replaceFeedback(session, step.kind === "edit" ? null : step);
}

export async function undoLatest(
  session: TreeListSession,
  view: View,
  actor: string,
): Promise<UndoOutcome> {
  if (session.getSnapshot().readOnly) return { kind: "nothing" };
  clearTreeFeedback(session);
  const stack = stackOf(session);
  for (let at = stack.length - 1; at >= 0; at -= 1) {
    const step = stack[at] as TreeStep;
    if (step.draft !== view.draft) continue;
    if (step.kind === "delete" && rests(session, step)) continue;
    stack.splice(at, 1);
    const undone = takeBack(session, step, view, actor);
    if (step.kind === "delete") step.onEnd?.();
    if (undone) return { kind: "undone", nodes: step.nodes };
  }
  return { kind: "nothing" };
}

function rests(session: TreeListSession, step: DeleteStep): boolean {
  const view: View = step.draft === null ? LIVE : { draft: step.draft };
  const writer = writerOf(session, view);
  return (
    step.records.some((record) => deleteStands(writer, view, record)) &&
    !step.records.some((record) => deleteHides(writer, view, record))
  );
}

export function endWhenRestored(session: TreeListSession, step: DeleteStep): void {
  const view: View = step.draft === null ? LIVE : { draft: step.draft };
  let resting = rests(session, step);
  const stop = session.subscribe(() => {
    const writer = writerOf(session, view);
    if (step.records.some((record) => deleteStands(writer, view, record))) {
      if (rests(session, step) === resting) return;
      resting = !resting;
      if (resting) step.onEnd?.();
      if (feedback.get(session) === step) changed();
      return;
    }
    stop();
    const stack = stackOf(session);
    const at = stack.indexOf(step);
    if (at < 0) return;
    stack.splice(at, 1);
    if (feedback.get(session) === step) {
      feedback.delete(session);
      changed();
    }
    step.onEnd?.();
  });
}

function writerOf(session: TreeListSession, view: View) {
  const { doc } = session.getSnapshot();
  if (!doc) throw new Error("Tree list is still loading.");
  return new TreeWriter(doc, "local", (asked) =>
    asked.draft === null
      ? session.replay(LIVE)
      : asked.draft === view.draft
        ? session.replay(asked)
        : null,
  );
}

function takeBack(session: TreeListSession, step: Records, view: View, actor: string): boolean {
  const writer = writerOf(session, view);
  const walked = takeBackAll(
    writer,
    actor,
    [...step.records].reverse().map((id) => ({ id, view })),
  );
  return [...walked.values()].some((back) => typeof back !== "string");
}
