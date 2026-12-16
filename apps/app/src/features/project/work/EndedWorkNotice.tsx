import { Trans } from "@lingui/react/macro";
import { type Work, workLifecycleState } from "@meridian/contracts/works";
import { workEndedState } from "@/client/query/owner-fate-copy";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorkCommandFailures } from "@/client/query/work-command-selectors";
import { useWorkMutations } from "@/client/query/work-mutations";
import { DocumentNotice } from "@/components/app/DocumentNotice";
import { WORK_LIFECYCLE_ICON } from "@/components/app/WorkIdentity";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { WorkCommandFailureRow } from "./WorkCommandFailureRow";

const WAYS_BACK = ["unarchive", "restore"] as const;

export function useBringWorkBack(projectId: string) {
  const { unarchive, restore } = useWorkMutations(projectId);
  return (work: Work) =>
    workLifecycleState(work) === "deleted"
      ? restore({ workId: work.id })
      : unarchive({ workId: work.id });
}

export function EndedWorkNotice({
  projectId,
  work,
  variant = "box",
  showFailure = true,
  className,
}: {
  projectId: string;
  work: Work;
  variant?: "box" | "strip";
  showFailure?: boolean;
  className?: string;
}) {
  const { canEditSpace } = useSpaceRole(projectId);
  const bringBack = useBringWorkBack(projectId);
  const failure = useWorkCommandFailures(projectId, WAYS_BACK).get(work.id);
  const strip = variant === "strip";
  const lifecycle = workLifecycleState(work);
  const deleted = lifecycle === "deleted";
  const Icon = WORK_LIFECYCLE_ICON[lifecycle];
  const sentence = workEndedState(deleted ? "work_deleted" : "work_archived");
  const action = deleted ? <Trans>Restore</Trans> : <Trans>Unarchive</Trans>;
  return (
    <div className={cn("min-w-0", className)}>
      {strip ? (
        <div
          role="status"
          className="flex min-h-8 min-w-0 items-center gap-[var(--chat-space-inline)] py-0.5 pr-1 pl-[var(--chat-card-pad-x)] text-xs"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 text-muted-foreground">{sentence}</p>
          {canEditSpace ? (
            <Button
              size="xs"
              variant="quiet"
              onClick={() => void bringBack(work)}
              className="shrink-0"
            >
              {action}
            </Button>
          ) : null}
        </div>
      ) : (
        <DocumentNotice
          icon={<Icon className="size-4" aria-hidden />}
          action={
            canEditSpace ? (
              <Button size="sm" variant="outline" onClick={() => void bringBack(work)}>
                {action}
              </Button>
            ) : undefined
          }
        >
          {sentence}
        </DocumentNotice>
      )}
      {showFailure && failure ? (
        <div className={strip ? "px-[var(--chat-card-pad-x)] pb-2" : "pt-2"}>
          <WorkCommandFailureRow failure={failure} />
        </div>
      ) : null}
    </div>
  );
}
