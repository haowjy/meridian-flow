import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { isDocumentEditCapability, projectToolPolicy } from "@meridian/contracts/agents";
import type { InspectSuccess } from "./agents-manager-store";
import { toolLabel } from "./tool-label";

type Item = InspectSuccess["items"][number];
const ALL_TOOLS = projectToolPolicy({}, "primary").size - 1;

export function ImportCapabilities({
  agents,
  uncheckedAgents,
}: {
  agents: readonly Item[];
  uncheckedAgents: ReadonlySet<string>;
}) {
  const rows = agents.map(({ name, sourcePath, capability }) => ({
    name,
    sourcePath,
    loads: capability !== undefined,
    allowed:
      capability?.tools.filter(({ effect }) => effect === "allow").map(({ name }) => name) ?? [],
    blocked:
      capability?.tools
        .filter(({ effect }) => effect === "deny")
        .map(({ name }) => name.replace(/^bash\((.*)\)$/, "$1")) ?? [],
    subagents: capability?.subagents.filter((name) => !uncheckedAgents.has(name)) ?? [],
  }));
  const shell = rows.filter(({ allowed }) => allowed.includes("bash")).length;
  const edits = rows.filter(({ allowed }) => allowed.some(isDocumentEditCapability)).length;
  const blocked = new Set(rows.flatMap(({ blocked }) => blocked)).size;
  const canCall = rows.filter(({ subagents }) => subagents.length > 0).length;
  const broadAccess =
    shell === agents.length && edits === agents.length
      ? [t`All can run shell commands and edit files.`]
      : [
          shell === agents.length
            ? t`All can run shell commands.`
            : shell > 0
              ? t`${shell} can run shell commands.`
              : null,
          edits === agents.length
            ? t`All can edit files.`
            : edits > 0
              ? t`${edits} can edit files.`
              : null,
        ];
  const facts = [
    ...(shell || edits ? broadAccess : [t`None can run shell commands or edit files.`]),
    blocked > 0
      ? plural(blocked, {
          one: "# shell command pattern blocked.",
          other: "# shell command patterns blocked.",
        })
      : null,
    canCall > 0 ? t`${canCall} can call named Agents.` : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <p className="text-sm text-foreground">{facts.join(" ")}</p>
      <details>
        <summary className="focus-ring w-fit cursor-pointer rounded-sm font-medium text-muted-foreground hover:text-foreground">
          <Trans>Agent tools and calls</Trans>
        </summary>
        <ul className="mt-2 divide-y divide-border-subtle">
          {rows.map(({ name, sourcePath, loads, allowed, blocked, subagents }) => {
            const labels = new Set(allowed.map(toolLabel).filter(Boolean));
            return (
              <li key={sourcePath} className="flex flex-col gap-0.5 py-1.5">
                <span className="wrap-anywhere font-medium text-foreground">{name}</span>
                {loads ? (
                  <>
                    <span className="wrap-anywhere text-muted-foreground">
                      {!allowed.length
                        ? t`No tools`
                        : allowed.length === ALL_TOOLS
                          ? t`All Flow tools`
                          : [...labels].join(", ")}
                    </span>
                    {blocked.length > 0 ? (
                      <span className="wrap-anywhere text-muted-foreground">
                        {t`Blocked shell patterns: ${blocked.join(", ")}`}
                      </span>
                    ) : null}
                    {subagents.length > 0 ? (
                      <span className="wrap-anywhere text-muted-foreground">
                        {t`Can call: ${subagents.join(", ")}`}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <span className="text-muted-foreground">
                    <Trans>Won't load</Trans>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </details>
    </div>
  );
}
