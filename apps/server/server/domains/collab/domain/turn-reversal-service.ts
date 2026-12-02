import type { ReverseTurnCommandResult } from "@meridian/contracts/drafts";
import type { ReversalOutcome } from "@meridian/contracts/protocol";
import type { ProjectId, ThreadId, WorkId } from "@meridian/contracts/runtime";
import {
  CommandConflictError,
  type CommandEnvelope,
  CommandExistsError,
  commandDigest,
  replay,
} from "../../../shared/commands/command-record.js";
import { FileEditRefusedError, targetDocumentId } from "../../file-policy/index.js";
import type { ReverseThreadContextInput, TurnReversalAccess } from "../contracts.js";
import type { DocumentCommands } from "./document-commands.js";
import type { TurnEditedDocumentId } from "./turn-live-lineage.js";

export type ThreadContextReversalResolver = {
  requireThreadOwner(input: {
    threadId: string;
    userId: string;
  }): Promise<{ projectId: ProjectId }>;
};

export type TurnReversalServiceDeps = {
  turnInverse: Pick<import("./turn-inverse-service.js").TurnInverseService, "reverseTurn">;
  lockChats(input: { receiptWorkIds: readonly WorkId[]; threadId: ThreadId }): Promise<void>;
  resolveDocumentUri(documentId: string): Promise<string | null>;
  listTurnTargets(threadId: string, turnId: string): Promise<TurnEditedDocumentId[]>;
  threadContext: ThreadContextReversalResolver;
  commands: DocumentCommands;
  reverseTurnDrafts?: (
    envelope: CommandEnvelope,
    turn: Pick<ReverseThreadContextInput, "threadId" | "turnId">,
  ) => Promise<{
    documents: { documentId: string; draftId: string }[];
    tree: number;
  }>;
};

export function createTurnReversalService(input: TurnReversalServiceDeps): TurnReversalAccess {
  const reverseTurn = input.turnInverse.reverseTurn;

  async function reverseDocuments(
    query: Parameters<typeof reverseTurn>[0],
    targets: readonly TurnEditedDocumentId[],
  ): Promise<ReversalOutcome> {
    try {
      return await reverseTurn(query);
    } catch (cause) {
      if (!(cause instanceof FileEditRefusedError)) throw cause;
      const denied = cause.refused.flatMap((denial) =>
        denial.target.kind === "container" ? [] : [targetDocumentId(denial.target)],
      );
      const documentIds = denied.length
        ? [...new Set(denied)]
        : [...new Set(targets.map((target) => target.documentId))];
      const documents = await Promise.all(
        documentIds.map(async (documentId) => ({
          documentId,
          uri: (await input.resolveDocumentUri(documentId)) ?? documentId,
          status: "permission_denied" as const,
        })),
      );
      return {
        status: "permission_denied",
        documents,
      } satisfies ReversalOutcome;
    }
  }

  async function reverse(
    command: ReverseThreadContextInput,
    envelope: CommandEnvelope,
  ): Promise<ReverseTurnCommandResult> {
    const targets = await input.listTurnTargets(command.threadId, command.turnId);
    const query = {
      projectId: envelope.projectId,
      threadId: command.threadId,
      turnId: command.turnId,
      actor: { type: "user" as const, userId: command.userId },
      ...(targets.length
        ? { documentIds: [...new Set(targets.map((target) => target.documentId))] }
        : {}),
    };
    const alongside = await command.alongside?.();
    await input.lockChats({ receiptWorkIds: alongside?.workIds ?? [], threadId: command.threadId });
    const live = await reverseDocuments(query, targets);
    const draft =
      live.status !== "permission_denied"
        ? await input.reverseTurnDrafts?.(envelope, command)
        : undefined;
    const documents: ReversalOutcome =
      draft && (draft.documents.length || draft.tree)
        ? {
            ...live,
            status:
              live.status === "partial" || live.documents.some((doc) => doc.status === "expired")
                ? "partial"
                : "reversed",
            documents: [
              ...live.documents,
              ...(await Promise.all(
                draft.documents.map(async ({ documentId, draftId }) => ({
                  documentId,
                  uri: (await input.resolveDocumentUri(documentId)) ?? documentId,
                  destination: { kind: "draft" as const, draftId },
                  status: "reversed" as const,
                })),
              )),
            ],
          }
        : live;
    const outcome = alongside ? await alongside.run(documents) : documents;
    return { status: "reversed", outcome };
  }

  async function settle(
    envelope: CommandEnvelope,
    effect: () => Promise<ReverseTurnCommandResult>,
  ): Promise<ReversalOutcome> {
    const stored = async (): Promise<ReversalOutcome | null> => {
      const found = replay<ReverseTurnCommandResult>(
        await input.commands.lookup(envelope),
        envelope.commandId,
      );
      if (!found) return null;
      if (found.status === "conflict") throw new CommandConflictError(envelope.commandId);
      return found.outcome;
    };
    const first = await stored();
    if (first) return first;
    try {
      return (await input.commands.run(envelope, effect)).outcome;
    } catch (cause) {
      if (cause instanceof CommandExistsError) {
        const winner = await stored();
        if (winner) return winner;
      }
      throw cause;
    }
  }

  return {
    reverseTurn,
    async reverseThreadContext(command) {
      const { projectId } = await input.threadContext.requireThreadOwner(command);
      const envelope: CommandEnvelope = {
        commandId: command.commandId,
        accountId: command.userId,
        projectId,
        kind: "reverse_turn",
        digest: commandDigest({
          accountId: command.userId,
          projectId,
          kind: "reverse_turn",
          selectors: { threadId: command.threadId, turnId: command.turnId },
          body: {},
        }),
      };
      return settle(envelope, () => reverse(command, envelope));
    },
  };
}
