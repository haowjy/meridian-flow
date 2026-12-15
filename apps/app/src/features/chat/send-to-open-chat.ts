import { DEFAULT_AGENT_SLUG } from "@meridian/contracts/agents";
import type { ThreadListItem } from "@meridian/contracts/protocol";
import { NO_OVERRIDES, type ThreadOverrides } from "@meridian/contracts/threads";
import { isWorkArchived } from "@meridian/contracts/works";
import type { ReferenceNodeInput } from "@meridian/thread-client";
import type { JSONContent } from "@tiptap/core";
import { useCallback } from "react";
import { useSharedAccountSettings } from "@/client/account/AccountSettingsProvider";
import { useAccountId } from "@/client/account/account-context";
import { isThreadAwaitingCreation, type NewChatSubmission } from "@/client/chat-submissions";
import {
  type ComposerFoldedAttrs,
  type ComposerSubmitEnvelope,
  composerDocHasContent,
  composerFoldedContent,
  composerReferenceContent,
  serializeComposerDraft,
} from "@/client/chat-submissions/composer-document";
import {
  driveRecordedSubmission,
  recordAndProjectSubmission,
} from "@/client/chat-submissions/owner";
import { useLastShownChat } from "@/client/project-shell/store";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { useWorks, workFromSnapshot } from "@/client/query/useWorks";
import { useThreadActions } from "@/client/stores";
import { pickableAgents } from "@/features/agents";
import { boundAgentRow, creationAgentOf } from "@/features/agents/creation-agent";
import { useOptionalChatNavigation } from "@/features/project/routing/chat-navigation";
import { useOptionalChatOnScreen, useOptionalPlace } from "@/features/project/side/SideView";
import { useShellTreeVersion } from "@/features/project/tree-version";
import { useWorkScope } from "@/features/project/use-work-scope";
import { sendProjectChat } from "./send-project-chat";

export type FoldedMessageInput = {
  noteDoc?: JSONContent | null;
  reference: ReferenceNodeInput;
  folded: ComposerFoldedAttrs;
};

export function buildFoldedMessageDoc({
  noteDoc,
  reference,
  folded,
}: FoldedMessageInput): JSONContent {
  const attachmentParagraph: JSONContent = {
    type: "paragraph",
    content: [
      composerReferenceContent(reference),
      { type: "text", text: " " },
      composerFoldedContent(folded),
    ],
  };
  if (noteDoc && composerDocHasContent(noteDoc) && Array.isArray(noteDoc.content)) {
    return {
      type: "doc",
      content: [...noteDoc.content, attachmentParagraph],
    };
  }
  return {
    type: "doc",
    content: [attachmentParagraph],
  };
}

export function buildFoldedMessageEnvelope(input: FoldedMessageInput): ComposerSubmitEnvelope {
  return serializeComposerDraft(buildFoldedMessageDoc(input));
}

export type SendToOpenChatInput = {
  envelope: ComposerSubmitEnvelope;
  titleHint: string;
};

export type SendToOpenChatResult = {
  threadId: string;
  created: boolean;
};

function newestPrimaryThread(
  threads: readonly ThreadListItem[] | null,
  workId?: string | null,
): ThreadListItem | null {
  let newest: ThreadListItem | null = null;
  for (const thread of threads ?? []) {
    if (thread.kind !== "primary") continue;
    if (workId !== undefined && thread.workId !== workId) continue;
    if (!newest || thread.createdAt > newest.createdAt) newest = thread;
  }
  return newest;
}

export function useSendToOpenChat(projectId: string | null) {
  const accountId = useAccountId();
  const threadActions = useThreadActions();
  const chatOnScreen = useOptionalChatOnScreen();
  const lastShownChatId = useLastShownChat(accountId, projectId ?? "");
  const place = useOptionalPlace();
  const chatNav = useOptionalChatNavigation();
  const { threads } = useProjectThreads(projectId ?? "", { enabled: Boolean(projectId) });
  const works = useWorks(projectId ?? "", { enabled: Boolean(projectId) });
  const scope = useWorkScope(projectId ?? "");
  const agents = useAgentCatalog(Boolean(projectId), projectId ?? undefined);
  const accountSettings = useSharedAccountSettings();
  const shell = useShellTreeVersion();

  const sendToOpenChat = useCallback(
    ({ envelope, titleHint }: SendToOpenChatInput): SendToOpenChatResult | null => {
      if (!projectId) return null;

      const revealChat = (threadId: string) => {
        if (place?.({ kind: "chat", chatId: threadId }) !== "side") {
          void chatNav?.openChat(threadId);
        }
      };

      const candidateId = chatOnScreen ?? (lastShownChatId || null);
      const openThreadId =
        candidateId &&
        (threads === null ||
          threads.some((thread) => thread.id === candidateId) ||
          isThreadAwaitingCreation(accountId, candidateId))
          ? candidateId
          : (newestPrimaryThread(threads, scope.workId)?.id ?? null);

      if (openThreadId) {
        const entry: NewChatSubmission = {
          recordId: envelope.submissionId,
          submissionId: envelope.submissionId,
          threadId: openThreadId,
          projectId,
          createdAt: new Date().toISOString(),
          text: envelope.text,
          blocks: [...envelope.blocks],
          references: [...envelope.references],
          activatedSkillSlugs: [...envelope.activatedSkillSlugs],
          draft: envelope.draft,
        };
        if (
          !recordAndProjectSubmission(accountId, entry, threadActions, {
            kind: "chat",
            id: openThreadId,
          })
        ) {
          return null;
        }
        driveRecordedSubmission(accountId, openThreadId);
        revealChat(openThreadId);
        return { threadId: openThreadId, created: false };
      }

      const pickable = pickableAgents(agents.agents ?? []);
      const composerSetup = accountSettings.value.composerSetup;
      const newest = newestPrimaryThread(threads);
      const rememberedAgent = composerSetup?.lastAgentSlug
        ? (pickable.find((item) => item.slug === composerSetup.lastAgentSlug) ?? null)
        : null;
      const defaultAgentRow =
        rememberedAgent ??
        (newest &&
          boundAgentRow(pickable, {
            name: newest.agentName,
            definitionRevisionId: newest.agentDefinitionRevisionId,
          })) ??
        pickable.find((candidate) => candidate.slug === DEFAULT_AGENT_SLUG) ??
        pickable[0] ??
        null;
      const agent = defaultAgentRow ? creationAgentOf(defaultAgentRow) : null;
      const selectedWork = scope.workId
        ? workFromSnapshot(
            works.noWork ? { works: works.works ?? [], noWork: works.noWork } : null,
            scope.workId,
          )
        : null;
      const work =
        selectedWork && (selectedWork.isNoWork || !isWorkArchived(selectedWork))
          ? selectedWork
          : (works.noWork ?? null);
      if (!agent || !work) return null;

      const savedOverrides = composerSetup?.perAgent?.[agent.slug];
      const overrides: ThreadOverrides = savedOverrides
        ? { model: savedOverrides.model ?? null, effort: savedOverrides.effort ?? null }
        : NO_OVERRIDES;
      const shownDraftId =
        shell?.work?.id === work.id && shell.showing === "draft" ? shell.draftId : work.draftId;

      const result = sendProjectChat({
        accountId,
        projectId,
        text: envelope.text,
        titleHint,
        blocks: envelope.blocks,
        references: envelope.references,
        submissionId: envelope.submissionId,
        draft: envelope.draft,
        activatedSkillSlugs: envelope.activatedSkillSlugs,
        agent,
        overrides,
        workId: work.id,
        workAiWriteMode: work.defaultAiWriteMode,
        workDraftId: work.isNoWork ? null : shownDraftId,
        draftScope: { kind: "new-chat", id: projectId },
        threadActions,
        selectChat: revealChat,
      });
      return result ? { threadId: result.threadId, created: true } : null;
    },
    [
      accountId,
      accountSettings.value.composerSetup,
      agents.agents,
      chatNav,
      chatOnScreen,
      lastShownChatId,
      place,
      projectId,
      scope.workId,
      shell?.draftId,
      shell?.showing,
      shell?.work?.id,
      threadActions,
      threads,
      works.noWork,
      works.works,
    ],
  );

  return sendToOpenChat;
}
