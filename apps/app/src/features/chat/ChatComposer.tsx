import type { DraftId } from "@meridian/contracts";
import type { Work } from "@meridian/contracts/protocol";
import { memo, type ReactNode, type Ref, useCallback, useEffect, useRef } from "react";
import type { ComposerSubmitEnvelope } from "@/client/chat-submissions/composer-document";
import type { useThreadAvailableSkills } from "@/client/query/useAvailableSkills";
import type { ComposerAgentControlProps } from "@/features/agents/ComposerAgentControl";
import { Composer, type ComposerChatCommand, type ComposerHandle } from "@/features/chat/composer";
import { chatUploadPort } from "@/features/chat/composer/chat-upload-port";
import type { useReferenceBrowserCatalog } from "@/features/editor/references/useReferenceBrowserCatalog";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { mainTabStripHasFocus, usePanePlace } from "@/features/project/pane-place";
import { useAskTakeover } from "./ask/useAskTakeover";
import { AnchoredCards } from "./ChatCards";
import { ChatComposerToolbar } from "./ChatComposerToolbar";
import { DraftDock } from "./DraftDock";
import type { ChatStop } from "./useChatStop";
import { useCommittedEvent } from "./useCommittedEvent";
import { useComposerSessionDraft } from "./useComposerSessionDraft";
import { useDraftDock } from "./useDraftDock";

type ChatComposerProps = {
  ref: Ref<ComposerHandle>;
  threadId: string;
  projectId: string;
  accountId: string;
  chatId: string;
  active: boolean;
  activeWork: Work | null;
  agent: ComposerAgentControlProps | null;
  running: boolean;
  stopStatus: ChatStop["status"];
  generating: boolean;
  runningTurn?: { draftId?: DraftId | null } | null;
  composerStrip?: ReactNode;
  swapBanner?: ReactNode;
  availableSkills: ReturnType<typeof useThreadAvailableSkills>["skills"];
  referenceCatalog: ReturnType<typeof useReferenceBrowserCatalog>;
  chatCommands: readonly ComposerChatCommand[];
  hasComposerCards: boolean;
  /** The recipient reads only message text: no references, skills, commands or attachments. */
  plainText?: boolean;
  placeholder?: string;
  onSubmit: (envelope: ComposerSubmitEnvelope) => Promise<boolean>;
  onStop: () => void;
};

function ChatComposerComponent({
  ref,
  threadId,
  projectId,
  accountId,
  chatId,
  active,
  activeWork,
  agent,
  running,
  stopStatus,
  generating,
  runningTurn,
  composerStrip,
  swapBanner,
  availableSkills,
  referenceCatalog,
  chatCommands,
  hasComposerCards,
  plainText = false,
  placeholder,
  onSubmit,
  onStop,
}: ChatComposerProps) {
  const place = usePanePlace();
  const draft = useComposerSessionDraft(accountId, { kind: "chat", id: threadId });
  const { setProject } = draft;
  useEffect(() => setProject(projectId), [setProject, projectId]);
  const composer = useRef<ComposerHandle | null>(null);
  const composerRef = useCallback(
    (handle: ComposerHandle | null) => {
      composer.current = handle;
      if (typeof ref === "function") ref(handle);
      else if (ref) ref.current = handle;
    },
    [ref],
  );
  const ask = useAskTakeover(accountId, threadId, composer);
  const dock = useDraftDock({ threadId, generating, active });
  const openReferenceDocument = useOpenInEditor(projectId);
  const onOpenReference = useCommittedEvent((reference: { uri: string; documentId: string }) => {
    void openReferenceDocument({ documentId: reference.documentId, uri: reference.uri });
  });

  return (
    <div data-command-surface data-debug-composer={threadId}>
      <Composer
        cards={hasComposerCards ? <AnchoredCards anchor="composer" /> : undefined}
        key={draft.key}
        autoFocus={place === "main" && !mainTabStripHasFocus()}
        initialDraft={draft.normalDraft}
        externalChange={draft.externalChange}
        onDraftChange={draft.updateDraft}
        onOpenReference={onOpenReference}
        ref={composerRef}
        takeover={ask.takeover}
        askOpen={ask.open}
        onComposerMutate={ask.takeover ? ask.holdOff : undefined}
        attached={
          <>
            {ask.askStrip || composerStrip ? (
              <div className="mx-[var(--chat-space-block)] rounded-t-xl border border-b-0 border-border bg-card">
                {ask.askStrip}
                {composerStrip}
              </div>
            ) : null}
            <DraftDock dock={dock} />
            {swapBanner}
          </>
        }
        running={running}
        stopStatus={stopStatus}
        placeholder={placeholder}
        referenceCatalog={plainText ? null : referenceCatalog}
        availableSkills={plainText ? null : availableSkills}
        commands={plainText ? null : chatCommands}
        uploads={
          plainText
            ? undefined
            : {
                port: chatUploadPort,
                scope: { kind: "chat", projectId, chatId },
                holder: draft.key,
              }
        }
        onSubmit={onSubmit}
        onStop={onStop}
        toolbarLeft={
          activeWork ? (
            <ChatComposerToolbar
              projectId={projectId}
              threadId={threadId}
              work={activeWork}
              agent={agent}
              runningTurn={runningTurn}
            />
          ) : undefined
        }
      />
    </div>
  );
}

export const ChatComposer = memo(ChatComposerComponent);
ChatComposer.displayName = "ChatComposer";
