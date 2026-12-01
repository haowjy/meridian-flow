import type { AcceptedAdmission, UserTurnAdmissionResult } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { addressesInText } from "../../../shared/web-address.js";
import {
  type TurnRepository,
  TurnStartConflictError,
  writerSendMetadata,
} from "../../threads/index.js";
import type { AskService } from "../asks/ask-service.js";
import { activatedSkillMetadata } from "../loop/activated-skills.js";
import type { DeliveryProducer } from "../loop/delivery/runtime-delivery.js";
import { queuedWriteModeSwitch } from "../loop/next-inbox-work.js";
import type { PersistenceDeps } from "../loop/persistence.js";
import type { InboxReader } from "../loop/ports.js";
import type { RunningTurnView } from "../loop/run-session.js";
import { persistWriterTurn } from "../loop/writer-enqueue.js";
import type { GivenAddresses } from "../ports/web.js";
import {
  type AdmissionPersistencePort,
  type AdmissionWriterProducer,
  replayAdmission,
} from "./user-turn-admission.js";

export function createWriterTurnProducer(deps: {
  persistence: PersistenceDeps;
  hub: { headSeq(threadId: ThreadId): Promise<bigint> };
  runner: { getRunningTurn(threadId: ThreadId): RunningTurnView | null };
  turns: Pick<TurnRepository, "findRunningAssistantId">;
  delivery: Pick<DeliveryProducer, "withThreadLock">;
  asks: Pick<AskService, "repliedInChat">;
  inbox: Pick<InboxReader, "selectPending">;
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
              await deps.asks.repliedInChat(threadId);
              const live = deps.runner.getRunningTurn(threadId);
              const replyId =
                live && live.kind !== "compaction"
                  ? (live.turnId ??
                    (await deps.turns.findRunningAssistantId(threadId, {
                      createdAfter: live.startedAt,
                    })))
                  : null;
              const joined =
                replyId && !queuedWriteModeSwitch(await deps.inbox.selectPending(threadId));

              await deps.givenAddresses.add(
                threadId,
                input.blocks.flatMap((block) =>
                  block.type === "text" ? addressesInText(block.text) : [],
                ),
              );
              await persistWriterTurn({
                persistence: deps.persistence,
                threadId,
                userTurnId,
                userBlocks: input.blocks,
                userTurnMetadata: writerSendMetadata(turnMetadata, joined ? "steer" : "send"),
                origin: "writer",
                producer,
                draft: {
                  id: userTurnId,
                  threadId,
                  intent: "message",
                  provenance: { kind: "writer", actorId: admission.actorUserId },
                  body: { kind: "text", text: input.text },
                  idempotencyKey: submissionId,
                },
              });
              const response: AcceptedAdmission = {
                kind: "accepted",
                threadId,
                submissionId,
                userTurnId,
                runStateVersion: await producer.publishRunState(),
                resumeAfterSeq,
                snapshotFloorNextSeq: ((await deps.hub.headSeq(threadId)) + 1n).toString(),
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
