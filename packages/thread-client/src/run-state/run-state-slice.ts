import { compareSeq } from "@meridian/contracts/protocol";
import type { RunState } from "@meridian/contracts/threads";
import {
  addIntent,
  answerIntent,
  dropIntent,
  failIntent,
  INITIAL_RUN_STATE_VIEW,
  type RunStateIntent,
  type RunStateView,
  receiveRecord,
} from "./run-state-view";

export type RunStateSlice = {
  view: RunStateView;
  history: string | null;
};

export const INITIAL_RUN_STATE_SLICE: RunStateSlice = {
  view: INITIAL_RUN_STATE_VIEW,
  history: null,
};

export type RunStateAction =
  | { type: "snapshot"; runState: RunState }
  | { type: "history"; runState: RunState }
  | { type: "record"; runState: RunState }
  | { type: "intent"; intent: RunStateIntent }
  | { type: "answer"; kind: RunStateIntent["kind"]; id: string; version: string }
  | { type: "drop"; kind: RunStateIntent["kind"]; id: string }
  | { type: "failHandBack"; id: string };

export function reduceRunState(state: RunStateSlice, action: RunStateAction): RunStateSlice {
  const view = reduceView(state.view, action);
  const next = view === state.view ? state : { ...state, view };
  if (action.type !== "history") return next;
  const { version } = action.runState;
  return next.history !== null && compareSeq(version, next.history) <= 0
    ? next
    : { ...next, history: version };
}

function reduceView(view: RunStateView, action: RunStateAction): RunStateView {
  switch (action.type) {
    case "intent":
      return addIntent(view, action.intent);
    case "answer":
      return answerIntent(view, action.kind, action.id, action.version);
    case "drop":
      return dropIntent(view, action.kind, action.id);
    case "failHandBack":
      return failIntent(view, action.id);
    case "snapshot":
    case "history":
    case "record":
      return receiveRecord(view, action.runState);
  }
}
