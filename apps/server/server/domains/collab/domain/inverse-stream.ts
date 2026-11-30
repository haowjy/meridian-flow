import type { TakenRoom } from "./model-reversal-planner.js";
import type { StoredInversePart } from "./turn-inverse-service.js";

export type InverseStep = {
  actionId: string;
  actionKind: "undo" | "revert";
  at: number;
  parts: StoredInversePart[];
  rooms: TakenRoom[];
};
