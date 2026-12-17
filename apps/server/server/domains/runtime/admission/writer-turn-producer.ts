import type { AcceptedAdmission, UserTurnAdmissionResult } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { addressesInText } from "../../../shared/web-address.js";
import {
  type TurnRepository,
  TurnStartConflictError,
  writerSendMetadata,
} from "../../threads/index.js";
import type { AskService } from "../asks/ask-service.js";
import { persistWriterTurn } from "../loop/controls/writer-enqueue.js";
import type { DeliveryProducer } from "../loop/delivery/runtime-delivery.js";
import type { RunningTurnView } from "../loop/lifecycle/run-session.js";
import type { PersistenceDeps } from "../loop/persistence.js";
import type { InboxMessage, InboxReader } from "../loop/ports.js";
import { activatedSkillMetadata } from "../loop/prompt/activated-skills.js";
import type { GivenAddresses } from "../ports/web.js";
import {
  type AdmissionPersistencePort,
  type AdmissionWriterProducer,
  InvalidAdmissionError,
  replayAdmission,
} from "./user-turn-admission.js";

export function createWriterTurnProducer(deps: {
  persistence: PersistenceDeps;
  hub: { headSeq(threadId: ThreadId): Promise<bigint> };
  runner: { getRunningTurn(threadId: ThreadId): RunningTurnView | null };
  turns: Pick<TurnRepository, "findRunningAssistantId">;
  delivery: Pick<DeliveryProducer, "withThreadLock">;
  asks: Pick<AskService, "repliedInChat">;
  inbox: Pick<InboxReader, "selectPending" | "readPendingProjection"> & {
    findMessage(id: string): Promise<InboxMessage | null>;
  };
  records: AdmissionPersistencePort;
  givenAddresses: Pick<GivenAddresses, "add">;
  threadHasLiveWork(threadId: ThreadId): Promise<boolean>;
  attachDocument(
    threadId: string,
    documentId: string,
    relationship: "reading" | "created",
  ): Promise<unknown>;
}): AdmissionWriterProducer {
  return {
    async enqueue(input): Promise<UserTurnAdmissionResult> {
      const { admission, fingerprint } = input;
      const { threadId, submissionId } = admission;
      const userTurnId = crypto.randomUUID() as TurnId;
      const turnMetadata =
        activatedSkillMetadata(admission.activatedSkillSlugs ?? []) ??
        input.userTurnMetadata ??
        null;
      const resumeAfterSeq = (await deps.hub.headSeq(threadId)).toString();

      for (let attempt = 0; ; attempt += 1) {
        try {
          return await deps.delivery.withThreadLock(threadId, async (producer) => {
            const existing = await deps.records.lookup(threadId, submissionId);
            if (existing) return replayAdmission(existing, submissionId, fingerprint);

            if (!(await deps.threadHasLiveWork(threadId))) {
              const code = "work_unavailable";
              await deps.records.insert(admission, { state: "rejected", fingerprint, code });
              return { kind: "rejected", submissionId, code };
            }

            const persist = async () => {
              const editOfTurnId = admission.editOfTurnId;
              let handedBack: AcceptedAdmission["handedBack"];
              let sendKind: "send" | "steer" = "send";
              let editPrevTurnId: TurnId | null | undefined;
              if (editOfTurnId) {
                const target = await deps.persistence.repos.turns.findById(editOfTurnId);
                if (
                  !target ||
                  target.threadId !== threadId ||
                  target.role !== "user" ||
                  target.origin !== "writer"
                ) {
                  throw new InvalidAdmissionError("editOfTurnId must reference a writer turn");
                }
                const targetInbox = await deps.inbox.findMessage(editOfTurnId);
                if (targetInbox && targetInbox.deliveredAt === null) {
                  const projection = await deps.inbox.readPendingProjection(threadId);
                  const holderTurn =
                    projection.run?.turnId && projection.run.messageIds.includes(editOfTurnId)
                      ? await deps.persistence.repos.turns.findById(projection.run.turnId)
                      : null;
                  if (holderTurn?.role !== "assistant") {
                    throw new InvalidAdmissionError(
                      "editOfTurnId cannot target an undelivered queued message",
                    );
                  }
                }
                editPrevTurnId = (target.prevTurnId ?? null) as TurnId | null;
              } else {
                await deps.asks.repliedInChat(threadId);
                const live = deps.runner.getRunningTurn(threadId);
                const replyId =
                  live && live.kind !== "compaction"
                    ? (live.turnId ??
                      (await deps.turns.findRunningAssistantId(threadId, {
                        createdAfter: live.startedAt,
                      })))
                    : null;
                const [activeTurn, liveThread] = replyId
                  ? await Promise.all([
                      deps.persistence.repos.turns.findById(replyId),
                      deps.persistence.repos.threads.findById(threadId),
                    ])
                  : [null, null];
                const targetChanged = Boolean(
                  activeTurn &&
                    liveThread &&
                    (activeTurn.workId !== liveThread.workId ||
                      activeTurn.draftId !== liveThread.draftId),
                );
                const joined = Boolean(replyId && !targetChanged);
                sendKind = joined ? "steer" : "send";
              }

              await deps.givenAddresses.add(
                threadId,
                input.blocks.flatMap((block) =>
                  block.type === "text" ? addressesInText(block.text) : [],
                ),
              );
              const writeTurn = (
                editBranch?: Parameters<typeof persistWriterTurn>[0]["editBranch"],
              ) =>
                persistWriterTurn({
                  persistence: deps.persistence,
                  threadId,
                  userTurnId,
                  userBlocks: input.blocks,
                  userTurnMetadata: writerSendMetadata(turnMetadata, sendKind),
                  origin: "writer",
                  producer,
                  editBranch,
                  draft: {
                    id: userTurnId,
                    threadId,
                    intent: "message",
                    provenance: { kind: "writer", actorId: admission.actorUserId },
                    body: { kind: "text", text: input.text },
                    idempotencyKey: submissionId,
                  },
                });
              if (editOfTurnId && editPrevTurnId !== undefined) {
                const prevTurnId = editPrevTurnId;
                const departed = await producer.departAndBranch({
                  requestId: submissionId,
                  targetTurnId: editOfTurnId,
                  branchParentTurnId: prevTurnId,
                  enter: (branchedEvent) => writeTurn({ prevTurnId, branchedEvent }),
                });
                if (departed.handedBack.length > 0) handedBack = departed.handedBack;
              } else {
                await writeTurn();
              }
              const response: AcceptedAdmission = {
                kind: "accepted",
                threadId,
                submissionId,
                userTurnId,
                runStateVersion: await producer.publishRunState(),
                resumeAfterSeq,
                snapshotFloorNextSeq: ((await deps.hub.headSeq(threadId)) + 1n).toString(),
                ...(handedBack ? { handedBack } : {}),
              };
              await deps.records.insert(admission, { state: "accepted", fingerprint, response });
              for (const reference of input.references) {
                if (reference.kind === "document") {
                  await deps.attachDocument(threadId, reference.documentId, reference.relationship);
                }
              }
              return response;
            };
            return deps.persistence.savepoint ? deps.persistence.savepoint(persist) : persist();
          });
        } catch (error) {
          if (!(error instanceof TurnStartConflictError) || attempt >= 2) throw error;
        }
      }
    },
  };
}
