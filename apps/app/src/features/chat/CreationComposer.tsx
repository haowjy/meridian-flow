import { t } from "@lingui/core/macro";
import { type Ref, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSelectionAvailableSkills } from "@/client/query/useAvailableSkills";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Composer, type ComposerHandle } from "@/features/chat/composer";
import { chatUploadPort } from "@/features/chat/composer/chat-upload-port";
import { useNewChatConnectionMarks } from "@/features/connections/NewChatConnectionMarks";
import { useReferenceBrowserCatalog } from "@/features/editor/references/useReferenceBrowserCatalog";
import { NewThreadComposerToolbar } from "@/features/project/chat/NewThreadComposerToolbar";
import { FolderMenuContext, type FolderMenuHost } from "@/features/project/context/FolderMenu";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { EndedWorkNotice } from "@/features/project/work/EndedWorkNotice";
import { DeletedChatCard } from "./DeletedChatCard";
import { useCreationComposer } from "./useCreationComposer";
import { useNewChatDefaults } from "./useNewChatDefaults";

export function CreationComposer({
  ref,
  projectId,
  newChatFocusRequestId = null,
  onNewChatFocusHandled,
}: {
  ref?: Ref<ComposerHandle>;
  projectId: string;
  newChatFocusRequestId?: number | null;
  onNewChatFocusHandled?: (id: number) => void;
}) {
  const creation = useCreationComposer(projectId);
  const composerRef = useRef<ComposerHandle | null>(null);
  const setComposerRef = useCallback(
    (handle: ComposerHandle | null) => {
      composerRef.current = handle;
      if (typeof ref === "function") ref(handle);
      else if (ref) ref.current = handle;
    },
    [ref],
  );
  useEffect(() => {
    if (newChatFocusRequestId == null) return;
    requestAnimationFrame(() => composerRef.current?.focus());
    onNewChatFocusHandled?.(newChatFocusRequestId);
  }, [newChatFocusRequestId, onNewChatFocusHandled]);
  const connectionMarks = useNewChatConnectionMarks(projectId);
  const {
    works,
    agents,
    composerSetup,
    rememberedOverrides,
    persistComposerSetup,
    workId,
    selectedWork: selected,
    endedWork,
    work,
    agent,
    overrides: activeOverrides,
    writeMode,
    context,
    worksReady,
    agentsReady,
    unavailableMessage,
    ready: choicesReady,
  } = useNewChatDefaults(projectId, creation.choices);
  const availableSkills = useSelectionAvailableSkills(agent?.selection ?? null, projectId);
  const [uploadedDraftChatId, setUploadedDraftChatId] = useState<string | null>(null);
  const draftUploads = useMemo(
    () => ({
      port: {
        ...chatUploadPort,
        intake: async (...args: Parameters<typeof chatUploadPort.intake>) => {
          const result = await chatUploadPort.intake(...args);
          setUploadedDraftChatId(creation.draft.chatId);
          return result;
        },
      },
      scope: { kind: "chat" as const, projectId, chatId: creation.draft.chatId },
      holder: creation.draft.key,
    }),
    [creation.draft.chatId, creation.draft.key, projectId],
  );
  const references = useReferenceBrowserCatalog({
    projectId,
    workId: work?.id,
    label: t`Reference a file`,
    chatThreadId: uploadedDraftChatId === creation.draft.chatId ? creation.draft.chatId : null,
  });
  const openDocument = useOpenInEditor(projectId);
  const folders = useMemo<FolderMenuHost>(
    () => ({
      projectId,
      openDocument: (documentId) => void openDocument({ documentId }),
    }),
    [openDocument, projectId],
  );
  return (
    <FolderMenuContext.Provider value={folders}>
      <Composer
        cards={
          creation.draft.notices.length > 0 || connectionMarks ? (
            <>
              {creation.draft.notices.map((notice) => (
                <DeletedChatCard
                  key={notice.threadId}
                  notice={notice}
                  onDismiss={() => creation.draft.dismissNotice(notice.threadId)}
                />
              ))}
              {connectionMarks}
            </>
          ) : undefined
        }
        key={creation.draft.key}
        initialDraft={creation.draft.normalDraft}
        externalChange={creation.draft.externalChange}
        ref={setComposerRef}
        autoFocus={false}
        attached={
          endedWork ? (
            <div className="mx-[var(--chat-space-block)] rounded-t-xl border border-b-0 border-border bg-card">
              <EndedWorkNotice projectId={projectId} work={endedWork} variant="strip" />
            </div>
          ) : undefined
        }
        onSubmit={async (envelope) => {
          if (!choicesReady || !context) return false;
          const sent = creation.submit(envelope, context);
          if (sent && context.agent.slug !== composerSetup?.lastAgentSlug) {
            persistComposerSetup(context.agent.slug, context.overrides);
          }
          return sent;
        }}
        onDraftChange={creation.draft.updateDraft}
        referenceCatalog={references}
        availableSkills={availableSkills.skills}
        onOpenReference={(reference) => {
          void openDocument({ documentId: reference.documentId, uri: reference.uri });
        }}
        uploads={draftUploads}
        submitDisabled={!choicesReady}
        submitDisabledReason={
          unavailableMessage ??
          (!worksReady
            ? t`Loading Works…`
            : !agentsReady
              ? agents.isError
                ? t`Couldn't load agents.`
                : t`Loading agents…`
              : undefined)
        }
        toolbarLeft={
          <NewThreadComposerToolbar
            projectId={projectId}
            work={selected}
            selectedWorkId={workId}
            agent={agent}
            overrides={activeOverrides}
            rememberedOverrides={rememberedOverrides}
            writeMode={writeMode}
            onAgentChange={(next) => {
              creation.updateChoices({ agent: next.agent, overrides: next.overrides });
              persistComposerSetup(next.agent.slug, next.overrides);
            }}
            onWorkChange={(selected) =>
              creation.updateChoices({ workId: selected.id, aiWriteMode: writeMode })
            }
            draftId={context?.workDraftId ?? null}
            onWriteModeChange={(mode) => creation.updateChoices({ aiWriteMode: mode })}
            onDraftChange={(draftId) =>
              selected &&
              creation.updateChoices({
                draft: { workId: selected.id, draftId },
                aiWriteMode: "draft",
              })
            }
          />
        }
      />
      {works.isError ? (
        <InlineErrorRow message={t`Work couldn’t load`} onRetry={works.refetch} />
      ) : null}
      {!endedWork && unavailableMessage ? (
        <p role="status" className="text-sm text-muted-foreground">
          {unavailableMessage}
        </p>
      ) : null}
    </FolderMenuContext.Provider>
  );
}
