import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { RefreshCw } from "lucide-react";
import {
  type AgentCommand,
  sameAgentPackage,
  useAgentCommandRecords,
  useAgentCommands,
} from "@/client/query/agent-commands";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { selectAgentsManagerItem } from "./agents-manager-store";
import type { PackageRef } from "./package-reference";

export function PackageUpdate({
  projectId,
  pkg: { level, folder },
  surface,
  version,
}: {
  projectId: string;
  pkg: PackageRef;
  surface: "manager" | "sidebar";
  version?: string | null;
}) {
  const pkg = { level, folder };
  const updates = useAgentCommands(projectId, surface);
  const commands = useAgentCommandRecords(projectId);
  const activeUpdate = commands.findLast(
    (record): record is AgentCommand<"agent_update"> =>
      !record.projectionOnly &&
      record.kind === "agent_update" &&
      record.state === "sending" &&
      sameAgentPackage(pkg, record.body.ref),
  );
  const pending = Boolean(activeUpdate);
  const updating = pending && !activeUpdate?.body.request.dependenciesOnly;
  const label = version
    ? t`Update available: ${version}`
    : version === null
      ? t`Update available`
      : t`Update`;
  const compact = surface === "sidebar";
  return (
    <Button
      type="button"
      variant={compact ? "quiet" : "outline"}
      size={compact ? "xs" : "sm"}
      className={compact ? "max-w-full text-jade-text" : "max-w-full"}
      disabled={pending}
      onClick={() => {
        if (surface === "manager") selectAgentsManagerItem(projectId, { kind: "package", pkg });
        void updates.submit("agent_update", pkg, pkg);
      }}
    >
      <RefreshCw aria-hidden className={cn("size-3.5", updating && "motion-safe:animate-spin")} />
      <span className="grid min-w-0">
        <span
          aria-hidden={updating}
          className={cn("col-start-1 row-start-1 truncate", updating && "invisible")}
        >
          {label}
        </span>
        <span
          aria-hidden={!updating}
          className={cn("col-start-1 row-start-1 truncate", !updating && "invisible")}
        >
          <Trans>Updating…</Trans>
        </span>
      </span>
    </Button>
  );
}
