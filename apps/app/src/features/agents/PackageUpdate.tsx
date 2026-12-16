import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { RefreshCw } from "lucide-react";
import { useAgentCommands } from "@/client/query/agent-commands";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { selectAgentsManagerItem } from "./agents-manager-store";
import type { PackageRef } from "./package-reference";

export function PackageUpdate({
  projectId,
  pkg: { level, folder },
  surface,
  version,
  onOpenRecord,
}: {
  projectId: string;
  pkg: PackageRef;
  surface: "manager" | "sidebar";
  version?: string;
  onOpenRecord?: () => void;
}) {
  const pkg = { level, folder };
  const updates = useAgentCommands(projectId, surface);
  const updating = updates.record("agent_update", pkg)?.state === "sending";
  const label = version ? t`Update available: ${version}` : t`Update`;
  const compact = surface === "sidebar";
  return (
    <Button
      type="button"
      variant={compact ? "quiet" : "outline"}
      size={compact ? "xs" : "sm"}
      className={compact ? "max-w-full text-jade-text" : "max-w-full"}
      disabled={updating}
      onClick={() => {
        if (onOpenRecord) {
          onOpenRecord();
          return;
        }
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
