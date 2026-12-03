import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import { DefinitionRow, FieldFindings } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";

export function AlsoInThisFile({
  reading,
  ownedKeys,
  findings,
  flashed = false,
  onRevealKey,
}: {
  reading: ReadableDefinitionReading;
  ownedKeys: ReadonlySet<string>;
  findings?: readonly AgentFinding[];
  flashed?: boolean;
  onRevealKey: (key: string) => void;
}) {
  const extraKeys = reading.frontmatter.map(([key]) => key).filter((key) => !ownedKeys.has(key));
  if (extraKeys.length === 0 && !findings?.length) return null;

  return (
    <DefinitionRow label={<Trans>Also in this file</Trans>} fieldId="other" flashed={flashed}>
      {extraKeys.length > 0 ? (
        <div className="flex flex-wrap gap-x-2.5 gap-y-1 pt-1">
          {extraKeys.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => onRevealKey(key)}
              className="focus-ring inline-flex items-center rounded-xs font-mono text-xs text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground max-md:min-h-11 max-md:px-1 coarse:min-h-11 coarse:px-1"
            >
              {key}
            </button>
          ))}
        </div>
      ) : null}
      <FieldFindings findings={findings} />
    </DefinitionRow>
  );
}
