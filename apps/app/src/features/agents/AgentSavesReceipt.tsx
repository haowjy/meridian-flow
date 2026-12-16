import type { SaveOutcome } from "@meridian/contracts/agents";
import { useProjectDocumentNavigationProjectId } from "@/features/project/context/open-project-document";
import { scopeLabelOf } from "./agents-flat-list";
import { PublishedPackageReceipt } from "./PackageActionReceipts";
import { SaveResult, saveResultHeading } from "./SaveResult";

export function AgentSavesReceipt({ outcomes }: { outcomes: readonly SaveOutcome[] }) {
  const projectId = useProjectDocumentNavigationProjectId();
  if (outcomes.length === 0) return null;
  return (
    <div
      className="overflow-hidden rounded-lg border border-border bg-card text-xs text-muted-foreground"
      data-agent-saves-receipt
    >
      <ul className="flex flex-col">
        {outcomes.map((outcome, index) => (
          <li
            key={`${outcome.level}:${outcome.folder}:${outcome.saveId ?? index}`}
            className={index > 0 ? "border-border-subtle border-t" : undefined}
          >
            <OutcomePart outcome={outcome} projectId={projectId} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function OutcomePart({ outcome, projectId }: { outcome: SaveOutcome; projectId: string | null }) {
  return (
    <div className="px-[calc(var(--chat-card-pad-x)-0.5rem)] py-[var(--chat-card-pad-y)]">
      <div className="flex min-h-[calc(var(--strip-row)-2px)] items-center gap-[var(--chat-space-inline)] px-2">
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {saveResultHeading(outcome)}
        </span>
        <span className="shrink-0">{scopeLabelOf(outcome.level)}</span>
        {projectId && outcome.undo ? (
          <PublishedPackageReceipt projectId={projectId} outcome={outcome} />
        ) : null}
      </div>
      <SaveResult outcome={outcome} projectId={projectId} />
    </div>
  );
}
