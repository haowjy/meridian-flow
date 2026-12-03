import { t } from "@lingui/core/macro";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { useRef } from "react";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import type { OpenDocument } from "@/client/stores";
import { role } from "@/components/ui/roles";
import type { TreeFile as ContextFile } from "@/core/project-tree/tree-view";
import { AccountMenu } from "@/features/account/AccountMenu";
import { cn } from "@/lib/utils";
import { useOpenProjectDocument } from "../context/open-project-document";
import { useSidebarWorkScope } from "../use-work-scope";
import { useManageWorks } from "../work/ManageWorksDialog";
import { InlineProjectTitle, type ProjectTitleEdit } from "./InlineProjectTitle";
import { MainModeSwitch } from "./MainModeSwitch";
import { PanelToggleSpacer } from "./PanelToggleButton";
import { ProjectMenu } from "./ProjectMenu";
import { SourcesBody } from "./sidebar/SourcesBody";
import { WorkScopePicker } from "./sidebar/WorkScopePicker";
import type { TitleEditHandle } from "./TitleEditSlot";

type LeftSidebarProps = {
  projectId: string;
  projectTitle: string;
  titleEdit: ProjectTitleEdit;
  editorWorkId: string | null;
  chatThreadId: string | null;
  contextLive: boolean;
  activeDocument: OpenDocument | null;
};

export function LeftSidebar({
  projectId,
  projectTitle,
  titleEdit,
  editorWorkId,
  chatThreadId,
  contextLive,
  activeDocument,
}: LeftSidebarProps) {
  const manageWorks = useManageWorks();
  const titleEditor = useRef<TitleEditHandle>(null);
  const openDocument = useOpenProjectDocument(projectId);
  const scope = useSidebarWorkScope(projectId, chatThreadId);
  const { canEditSpace } = useSpaceRole(projectId);

  const handleSelectFile = (
    scheme: ProjectContextTreeScheme,
    file: ContextFile,
    options?: { focus?: true },
  ) => {
    void openDocument({
      documentId: file.documentId,
      known: { scheme, file, workId: editorWorkId },
      workId: editorWorkId ?? undefined,
      ...options,
    });
  };
  const treeActiveScheme = activeDocument
    ? activeDocument.kind === "new"
      ? "space"
      : activeDocument.scheme
    : null;

  return (
    <nav
      aria-label={t`Workspace navigation`}
      className="relative flex h-full min-h-0 w-full flex-col gap-2 pb-1 text-foreground"
    >
      <div className="flex h-(--band-height) shrink-0 items-center gap-1 px-2">
        <PanelToggleSpacer />
        <InlineProjectTitle
          editRef={titleEditor}
          title={projectTitle}
          readOnly={!canEditSpace}
          {...titleEdit}
          className={cn(
            "focus-ring flex h-8 min-w-0 flex-1 cursor-default items-center rounded-md px-2 text-left font-semibold",
            role.row,
            canEditSpace && role.hover,
          )}
          inputClassName={cn("h-8 px-2 font-semibold", role.row)}
        />
        <ProjectMenu
          key={projectId}
          projectId={projectId}
          project={projectTitle}
          onRename={() => titleEditor.current?.start(projectTitle)}
        />
      </div>

      <WorkScopePicker
        projectId={projectId}
        chatThreadId={chatThreadId}
        workId={scope.effectiveWorkId}
        pickedWorkId={scope.pickedWorkId}
        onPick={scope.setWorkId}
        onManage={() => manageWorks?.open()}
      />
      <MainModeSwitch projectId={projectId} className="mx-2" />
      <div className="flex min-h-0 flex-1 flex-col">
        <SourcesBody
          projectId={projectId}
          editorWorkId={editorWorkId}
          chatThreadId={chatThreadId}
          contextLive={contextLive}
          activeScheme={treeActiveScheme}
          activeWorkId={activeDocument?.kind === "new" ? null : (activeDocument?.workId ?? null)}
          onSelectFile={handleSelectFile}
          scopeWorkId={scope.effectiveWorkId}
        />
        <div className="shrink-0 border-t border-border-subtle px-2 pt-1">
          <AccountMenu variant="row" />
        </div>
      </div>
    </nav>
  );
}
