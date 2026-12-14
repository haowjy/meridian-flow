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
};

export function RecentDocumentsLanding({
  projectId,
  editorWorkId = null,
  onNewDocument,
}: RecentDocumentsLandingProps) {
  const openDocument = useOpenInEditor(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const discarded = useDocumentNotice(projectId, null);

  return (
    <MainSurface joined className="flex min-h-0 flex-1 flex-col">
      <div
        data-command-surface
        className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3 p-4 sm:p-6"
      >
        {discarded ? <DraftNoticeLine notice={discarded} className="px-0" /> : null}
        <DocumentChoices
          projectId={projectId}
          current={null}
          editableOnly={false}
          showOpenTabs={false}
          recentLinks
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
