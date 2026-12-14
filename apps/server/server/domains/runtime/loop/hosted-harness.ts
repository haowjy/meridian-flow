import type { UserId } from "@meridian/contracts";
import type { Thread, Turn } from "@meridian/contracts/threads";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import type { OrchestratorDeps } from "./orchestrator.js";
import type { RunLoopInput } from "./run-turn-port.js";
import type { ResolveClaudeModelEndpoint, TurnRoute } from "./runner-selection.js";
import type { AssembledNextTurnContext } from "./turn-context-assembly.js";

export interface HostedHarnessExecuteInput {
  deps: OrchestratorDeps;
  input: RunLoopInput;
  thread: Thread;
  currentTurn: Turn;
  allTurns: Turn[];
  preparedContext: AssembledNextTurnContext;
  inboxAckIds?: string[];
}

export interface HostedHarness {
  resolveRunner(input: {
    threadKind: Thread["kind"];
    turnRole: Turn["role"];
    route: TurnRoute;
  }): RunnerKind;
  execute(input: HostedHarnessExecuteInput): Promise<Turn>;
  resolveModelEndpoint: ResolveClaudeModelEndpoint;
  hasSession(writerId: UserId, sessionId: string): Promise<boolean>;
  close(): Promise<void>;
}
