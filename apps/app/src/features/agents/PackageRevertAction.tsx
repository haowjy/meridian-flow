import { t } from "@lingui/core/macro";
import type { RevertPackageRequest } from "@meridian/contracts/agents";
import { type AgentActionSurface, useAgentCommands } from "@/client/query/agent-commands";
import { Button } from "@/components/ui/button";
import type { PackageRef } from "./package-reference";

export function usePackageReverts(
  projectId: string,
  surface: AgentActionSurface,
  documentId?: string,
) {
  const commands = useAgentCommands(projectId, surface, documentId);
  return (pkg: PackageRef, to: RevertPackageRequest["to"], paths?: string[]) => ({
    label: to === "saved" ? t`Discard` : t`Take upstream's`,
    pending:
      commands.record(
        "agent_revert",
        pkg,
        (request) => request.to === to && JSON.stringify(request.paths) === JSON.stringify(paths),
      )?.state === "sending",
    apply: () => void commands.submit("agent_revert", pkg, { to, paths }),
  });
}

export function PackageRevertAction({
  action,
  label,
  word,
}: {
  action: ReturnType<ReturnType<typeof usePackageReverts>>;
  label?: string;
  word?: string;
}) {
  return (
    <Button
      type="button"
      variant="quiet"
      size="xs"
      aria-label={label ?? word ?? action.label}
      disabled={action.pending}
      onClick={(event) => {
        event.stopPropagation();
        action.apply();
      }}
    >
      {word ?? action.label}
    </Button>
  );
}
