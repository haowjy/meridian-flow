import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Lock, Users } from "lucide-react";
import { useAccountId } from "@/client/account/account-context";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import {
  useSetThreadVisibility,
  useSpaceMembers,
  useSpaceRole,
} from "@/client/query/useSpaceSharing";
import { useIsThreadPendingCreation } from "@/client/stores";
import { notifyFailure } from "@/components/app/failure-toast";
import { Chip } from "@/components/ui/chip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function ThreadVisibilityToggle({
  projectId,
  threadId,
}: {
  projectId: string;
  threadId: string;
}) {
  const accountId = useAccountId();
  const pendingCreation = useIsThreadPendingCreation(threadId);
  const { threads } = useProjectThreads(projectId);
  const { isOwner } = useSpaceRole(projectId);
  const { memberCount } = useSpaceMembers(projectId);
  const setVisibility = useSetThreadVisibility(projectId);

  const thread = threads?.find((entry) => entry.id === threadId) ?? null;
  if (pendingCreation || !thread || thread.kind !== "primary") return null;

  const isShared = thread.visibility === "space";
  const canToggle = thread.userId === accountId || isOwner;
  if (!canToggle || (memberCount <= 1 && !isShared)) return null;

  const handleToggle = () => {
    const next = isShared ? "private" : "space";
    void setVisibility.mutateAsync({ threadId, visibility: next }).catch((error) => {
      notifyFailure({
        key: `thread-visibility:${threadId}`,
        title: t`Couldn't update`,
        detail: error,
      });
    });
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Chip kind="state" tone={isShared ? "jade" : "neutral"} asChild>
          <button
            type="button"
            aria-pressed={isShared}
            disabled={setVisibility.isPending}
            onClick={handleToggle}
            className="focus-ring h-6 cursor-pointer px-2 hover:bg-ink-fill disabled:opacity-60"
          >
            {isShared ? (
              <>
                <Users className="size-3 shrink-0" aria-hidden />
                <Trans>Shared</Trans>
              </>
            ) : (
              <>
                <Lock className="size-3 shrink-0" aria-hidden />
                <Trans>Private</Trans>
              </>
            )}
          </button>
        </Chip>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {isShared ? (
          <Trans>Visible to everyone in this space</Trans>
        ) : (
          <Trans>Only you can see this chat</Trans>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
