import type { ReactNode } from "react";
import { useAccountId } from "@/client/account/account-context";
import { navigateBrowse, useCurrentBrowseFolder } from "@/client/project-shell/store";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { DraftNoticeLine, useDocumentNotice } from "@/features/draft-review/CommandNotice";
import { focusMain } from "@/features/editor/focus-on-open";
import { MainSurface } from "@/features/editor/MainSurface";
import { useOpenInEditor } from "./context/open-project-document";
import { DocumentChoices } from "./side/DocumentChoices";

type RecentDocumentsLandingProps = {
  projectId: string;
  editorWorkId?: string | null;
  onNewDocument?: () => void;
  toolbarLeading?: ReactNode;
};

export function RecentDocumentsLanding({
  projectId,
  editorWorkId = null,
  onNewDocument,
  toolbarLeading,
}: RecentDocumentsLandingProps) {
  const accountId = useAccountId();
  const openDocument = useOpenInEditor(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const discarded = useDocumentNotice(projectId, null);
  const folderId = useCurrentBrowseFolder(accountId, projectId);

  return (
    <MainSurface joined className="flex min-h-0 flex-1 flex-col">
      <div data-command-surface className="flex min-h-0 flex-1 flex-col">
        <DocumentChoices
          projectId={projectId}
          current={null}
          editableOnly={false}
          showOpenTabs={false}
          recentLinks
          folderId={folderId}
          onNavigateFolder={(next) => navigateBrowse(accountId, projectId, next)}
          toolbarLeading={toolbarLeading}
          contentClassName="mx-auto w-full max-w-2xl gap-3 p-4 sm:p-6"
          notice={discarded ? <DraftNoticeLine notice={discarded} className="px-0" /> : null}
          onNewDocument={canEditSpace ? onNewDocument : undefined}
          choose={(documentId) => {
            focusMain();
            void openDocument({
              documentId,
              workId: editorWorkId ?? undefined,
              to: "main",
            });
          }}
        />
      </div>
    </MainSurface>
  );
}
