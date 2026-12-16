import { Trans } from "@lingui/react/macro";
import { isWorkArchived } from "@meridian/contracts/works";
import type { AddressableWork } from "@/client/query/useWorks";
import { useWorkCommandFailures } from "@/client/query/work-command-selectors";
import { WorkName } from "@/components/app/WorkName";
import { Button } from "@/components/ui/button";
import { EndedWorkNotice } from "./EndedWorkNotice";
import { useWorkArchiveToggle } from "./useWorkArchiveToggle";
import type { WorkDeletion } from "./useWorkDeletion";
import { WorkActionsMenu } from "./WorkActionsMenu";
import { WorkCommandFailureRow } from "./WorkCommandFailureRow";
import { WorkGoal } from "./WorkGoal";
import { WorkTitleLine } from "./WorkTitleLine";
import { WorkHeading } from "./WorkTitles";

const HEADER_FAILURES = ["archive", "unarchive", "update"] as const;

export function WorkDetail({
  projectId,
  work,
  canEdit = true,
  deletion,
  onDeleted,
  onShowWork,
}: {
  projectId: string;
  work: AddressableWork;
  canEdit?: boolean;
  deletion: WorkDeletion;
  onDeleted: () => void;
  onShowWork: (workId: string) => void;
}) {
  const toggleArchive = useWorkArchiveToggle(projectId);
  const headerFailure = useWorkCommandFailures(projectId, HEADER_FAILURES).get(work.id);
  return (
    <article className="flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-col gap-1.5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <WorkTitleLine
              title={
                <WorkName work={work} className="gap-2">
                  <WorkHeading projectId={projectId} work={work} canEdit={canEdit} />
                </WorkName>
              }
              status={work.status}
              size="heading"
            />
          </div>
          {isWorkArchived(work) ? null : (
            <Button size="sm" variant="outline" onClick={() => onShowWork(work.id)}>
              <Trans>Show this Work</Trans>
            </Button>
          )}
          {canEdit ? (
            <WorkActionsMenu
              work={work}
              onToggleArchive={() => void toggleArchive(work)}
              onDelete={() => {
                deletion.remove(work);
                onDeleted();
              }}
            />
          ) : null}
        </div>
        {isWorkArchived(work) ? (
          <div className="mt-1.5 min-w-0">
            <EndedWorkNotice projectId={projectId} work={work} showFailure={false} />
          </div>
        ) : null}
        {headerFailure ? <WorkCommandFailureRow failure={headerFailure} /> : null}
        <WorkGoal work={work} projectId={projectId} canEdit={canEdit} />
      </header>
    </article>
  );
}
