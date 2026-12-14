import { t } from "@lingui/core/macro";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ComposerSubmitEnvelope } from "@/client/chat-submissions/composer-document";
import { composerSessionDraft, type EditTarget } from "@/client/chat-submissions/composer-drafts";
import type { useThreadAvailableSkills } from "@/client/query/useAvailableSkills";
import { Composer } from "@/features/chat/composer";
import { chatUploadPort } from "@/features/chat/composer/chat-upload-port";
import type { useReferenceBrowserCatalog } from "@/features/editor/references/useReferenceBrowserCatalog";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { useCommittedEvent } from "./useCommittedEvent";

export type InlineEditComposerProps = {
  accountId: string;
  threadId: string;
  projectId: string;
  chatId: string;
  target: EditTarget;
  availableSkills: ReturnType<typeof useThreadAvailableSkills>["skills"];
  referenceCatalog: ReturnType<typeof useReferenceBrowserCatalog>;
  onSubmit: (envelope: ComposerSubmitEnvelope) => Promise<boolean>;
  onCancel: () => void;
};

export function InlineEditComposer({
  accountId,
  threadId,
  projectId,
  chatId,
  target,
  availableSkills,
  referenceCatalog,
  onSubmit,
  onCancel,
}: InlineEditComposerProps) {
  const session = useMemo(
    () => composerSessionDraft(accountId, { kind: "chat", id: threadId }),
    [accountId, threadId],
  );
  useSyncExternalStore(session.subscribe, session.getVersion, session.getVersion);
  useEffect(() => () => session.flush(), [session]);

  const openReferenceDocument = useOpenInEditor(projectId);
  const onOpenReference = useCommittedEvent((reference: { uri: string; documentId: string }) => {
    void openReferenceDocument({ documentId: reference.documentId, uri: reference.uri });
  });

  const isCompaction = target.kind === "compaction";

  return (
    <div data-inline-edit-composer="" data-editing-kind={target.kind} className="w-full">
      <Composer
        key={`${session.key}:edit:${target.turnId}`}
        editing
        autoFocus
        initialDraft={session.editDraft}
        externalChange={session.editExternalChange()}
        onDraftChange={session.updateEditDraft}
        onSubmit={onSubmit}
        onCancelEdit={onCancel}
        onOpenReference={isCompaction ? undefined : onOpenReference}
        referenceCatalog={isCompaction ? null : referenceCatalog}
        availableSkills={isCompaction ? null : availableSkills}
        uploads={
          isCompaction
            ? undefined
            : {
                port: chatUploadPort,
                scope: { kind: "chat", projectId, chatId },
                holder: session.key,
              }
        }
        allowEmptySubmit={isCompaction}
        submitLabel={isCompaction ? t`Summarize` : t`Send`}
        placeholder={isCompaction ? t`Focus the summary on…` : t`Edit message`}
        ariaLabel={isCompaction ? t`Edit summary instructions` : t`Edit message`}
      />
    </div>
  );
}
