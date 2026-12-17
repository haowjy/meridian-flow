import { Trans } from "@lingui/react/macro";
import type { AgentPackageStatus } from "@meridian/contracts/agents";
import { openAgentsManager } from "../agents-manager-store";
import type { PackageRef } from "../package-reference";

export function ImportedFileHeader({
  projectId,
  status,
  pkg,
}: {
  projectId: string;
  status: AgentPackageStatus | undefined;
  pkg: PackageRef;
}) {
  const summary = status?.import;
  if (!status?.folder || !summary) return null;

  return (
    <div
      data-definition-origin=""
      className="mb-2 flex h-(--control-dense) flex-nowrap items-center gap-x-3 text-xs text-muted-foreground coarse:h-11"
    >
      <span className="min-w-0 truncate">
        <Trans>
          From{" "}
          <button
            type="button"
            className="focus-ring cursor-pointer rounded-sm text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-foreground"
            onClick={() => openAgentsManager(projectId, { kind: "package", pkg })}
          >
            {summary.title}
          </button>
          {summary.version ? ` ${summary.version}` : ""}
        </Trans>
      </span>
    </div>
  );
}
