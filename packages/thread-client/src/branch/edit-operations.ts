import {
  apiThreadControlsPath,
  apiThreadMessagePath,
  enqueueThreadControlResponseSchema,
  type SendMessageRequest,
  type SendMessageResponse,
  sendMessageResponseSchema,
} from "@meridian/contracts/protocol";
import type {
  EnqueueThreadControlRequest,
  EnqueueThreadControlResponse,
  RunState,
} from "@meridian/contracts/threads";
import {
  classifyAnswer,
  type FrozenRequest,
  type HttpPort,
  postFrozen,
} from "../hand-back/classify";

export type EditMessageInput = SendMessageRequest & { editOfTurnId: string };

export type EditMessageOutcome =
  | { kind: "confirmed"; response: SendMessageResponse }
  | { kind: "refused"; status: number }
  | { kind: "ambiguous"; request: FrozenRequest };

export async function postEditMessage(
  ports: { http: HttpPort },
  threadId: string,
  input: EditMessageInput,
): Promise<EditMessageOutcome> {
  const request: FrozenRequest = {
    path: apiThreadMessagePath(threadId),
    body: input satisfies SendMessageRequest,
  };
  const verdict = classifyAnswer(await postFrozen(ports.http, request), sendMessageResponseSchema);
  if (verdict.kind === "refused") return verdict;
  if (verdict.kind === "ambiguous") return { kind: "ambiguous", request };
  return { kind: "confirmed", response: verdict.answer };
}

export type CompactEditInput = {
  id: string;
  editOfTurnId: string;
  instructions?: string;
};

export type CompactEditOutcome =
  | { kind: "confirmed"; response: EnqueueThreadControlResponse }
  | { kind: "refused"; status: number }
  | { kind: "ambiguous"; request: FrozenRequest };

export type CompactEditPorts = {
  http: HttpPort;
  runState?: { receive(record: RunState): void };
};

export async function postCompactEdit(
  ports: CompactEditPorts,
  threadId: string,
  input: CompactEditInput,
): Promise<CompactEditOutcome> {
  const body: EnqueueThreadControlRequest = {
    id: input.id,
    control: {
      kind: "compact",
      editOfTurnId: input.editOfTurnId,
      ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
    },
  };
  const request: FrozenRequest = { path: apiThreadControlsPath(threadId), body };
  const verdict = classifyAnswer(
    await postFrozen(ports.http, request),
    enqueueThreadControlResponseSchema,
  );
  if (verdict.kind === "refused") return verdict;
  if (verdict.kind === "ambiguous") return { kind: "ambiguous", request };
  ports.runState?.receive(verdict.answer.runState);
  return { kind: "confirmed", response: verdict.answer };
}
