import { t } from "@lingui/core/macro";
import { useRef } from "react";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { role } from "@/components/ui/roles";
import { AccountMenu } from "@/features/account/AccountMenu";
import { cn } from "@/lib/utils";
import { useWorkScope } from "../use-work-scope";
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
};

export function LeftSidebar({
  projectId,
  projectTitle,
  titleEdit,
  editorWorkId,
  chatThreadId,
  contextLive,
}: LeftSidebarProps) {
  const manageWorks = useManageWorks();
  const titleEditor = useRef<TitleEditHandle>(null);
  const scope = useWorkScope(projectId);
  const { canEditSpace } = useSpaceRole(projectId);

  return (
    <nav
      data-command-surface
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

      <div className="flex shrink-0 items-center gap-1.5 px-2">
        <WorkScopePicker
          projectId={projectId}
          workId={scope.workId}
          onPick={scope.setWorkId}
          onManage={() => manageWorks?.open()}
          className="min-w-0 flex-1"
        />
        <MainModeSwitch projectId={projectId} compact />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <SourcesBody
          projectId={projectId}
          editorWorkId={editorWorkId}
          chatThreadId={chatThreadId}
          contextLive={contextLive}
          scopeWorkId={scope.workId}
        />
        <div className="shrink-0 border-t border-border-subtle px-2 pt-1">
          <AccountMenu variant="row" />
        </div>
      </div>
    </nav>
  );
}
