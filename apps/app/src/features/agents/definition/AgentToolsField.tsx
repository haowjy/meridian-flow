import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { ToolCatalog } from "@meridian-flow/mars-schema";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ResponsivePicker } from "@/components/ui/responsive-menu";
import { loadedMars } from "@/lib/mars-schema";
import { cn } from "@/lib/utils";
import { toolLabel } from "../tool-label";
import type { AnchoredFindings } from "./anchored-findings";
import { FieldFindings, PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import { flowToolCatalog } from "./field-catalog";
import { readAgentToolRules, summarizeTools, type ToolAction } from "./property-summaries";
import type { WriteField } from "./use-field-write";

function collectFlowNativeTools(catalog: ToolCatalog | null): ReadonlySet<string> {
  const names = new Set<string>();
  if (!catalog) return names;
  for (const cap of catalog.capabilities) {
    if (cap.native?.kind === "tools") {
      for (const tool of cap.native.tools) names.add(tool);
    } else if (cap.native?.kind === "scoped-tools") {
      for (const tool of cap.native.unscoped) names.add(tool);
      for (const tool of cap.native.scoped) names.add(tool);
    }
  }
  if (catalog.mcp.support.kind === "connection-tools") {
    for (const tool of catalog.mcp.support.tools) names.add(tool);
  }
  return names;
}

function isFlowToolKey(
  capability: string,
  action: ToolAction,
  nativeTools: ReadonlySet<string>,
): boolean {
  try {
    const rule = loadedMars()?.project([{ capability, action }], "meridian-flow").rules[0];
    if (!rule) return false;
    if (rule.status === "absent") return false;
    if (rule.status === "unknown") return nativeTools.has(rule.rule.capability);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "input.invalid") return false;
    throw error;
  }
}

export function AgentToolsField({
  reading,
  findings,
  editable,
  held,
  open,
  onToggle,
  flashed,
  write,
}: {
  reading: ReadableDefinitionReading;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  open: boolean;
  onToggle: () => void;
  flashed: boolean;
  write: WriteField;
}) {
  const rules = readAgentToolRules(reading);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [unaddressable, setUnaddressable] = useState(false);

  const catalog = flowToolCatalog();
  const nativeTools = collectFlowNativeTools(catalog);
  const existingKeys = new Set(rules.map(([key]) => key));
  const pickableTools: Array<{ key: string; label: string; detail?: string }> = catalog
    ? [
        ...(existingKeys.has(catalog.wildcard)
          ? []
          : [
              {
                key: catalog.wildcard,
                label: toolLabel(catalog.wildcard) ?? catalog.wildcard,
                detail: t`Default for tools not listed`,
              },
            ]),
        ...catalog.capabilities
          .filter(
            (cap) =>
              cap.native !== null && cap.native.kind !== "absent" && !existingKeys.has(cap.name),
          )
          .map((cap) => ({
            key: cap.name,
            label: toolLabel(cap.name) ?? cap.name,
            detail:
              cap.native?.kind === "tools" &&
              (cap.native.tools.length > 1 || cap.native.tools[0] !== cap.name)
                ? `${cap.name} → ${cap.native.tools.join(", ")}`
                : cap.name,
          })),
      ]
    : [];
  const summary = summarizeTools(rules);

  const fieldFindings = findings.get("field:tools");
  const allFindings: AgentFinding[] = [
    ...(fieldFindings ?? []),
    ...rules.flatMap(([key]) => findings.get(`tools:${key}`) ?? []),
  ];

  const setRuleAction = (ruleKey: string, action: ToolAction) => {
    if (held || !editable) return;
    const ok = write([{ kind: "set", path: ["tools", ruleKey], value: action }]);
    setUnaddressable(!ok);
  };

  const addRule = (ruleKey: string) => {
    if (held || !editable) return;
    const ok = write([{ kind: "set", path: ["tools", ruleKey], value: "deny" }]);
    setUnaddressable(!ok);
  };

  const removeRule = (ruleKey: string) => {
    if (held || !editable) return;
    const ok = write((latest) => {
      const current = readAgentToolRules(latest);
      const remaining = current.filter(([key]) => key !== ruleKey);
      if (remaining.length === 0) return [{ kind: "remove", path: ["tools"] }];
      return [{ kind: "remove", path: ["tools", ruleKey] }];
    });
    setUnaddressable(!ok);
  };

  return (
    <PropertyFieldRow
      label={<Trans>Tools</Trans>}
      summary={summary.text}
      mutedSummary={summary.muted}
      fieldId="tools"
      open={open}
      onToggle={onToggle}
      findings={fieldFindings}
      badgeFindings={allFindings}
      flashed={flashed}
    >
      <div className="flex flex-col">
        {rules.map(([key, action]) => {
          const base = key.replace(/\(.*$/, "");
          const isPlain = base === key;
          const isFlow = isFlowToolKey(key, action, nativeTools);
          const plainLabel = isPlain ? toolLabel(key) : null;
          const showAsk = action === "ask";
          const rowFindings = findings.get(`tools:${key}`);

          return (
            <div key={key} data-tool-row={key}>
              <div className="group grid min-h-8 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 py-0.5 max-md:min-h-11 coarse:min-h-11">
                <div className="flex min-w-0 items-baseline gap-2 overflow-hidden whitespace-nowrap">
                  <span
                    className={cn(
                      "truncate text-[0.8125rem]",
                      !isFlow
                        ? "font-mono text-xs font-normal text-muted-foreground"
                        : plainLabel
                          ? "font-medium text-foreground"
                          : "font-mono text-xs font-medium text-foreground",
                    )}
                  >
                    {plainLabel ?? key}
                  </span>
                  {!isFlow ? (
                    <span className="truncate text-xs text-muted-foreground">
                      <Trans>Not a Flow tool</Trans>
                    </span>
                  ) : plainLabel && key !== "*" ? (
                    <span className="truncate font-mono text-xs text-muted-foreground">{key}</span>
                  ) : null}
                </div>

                <fieldset
                  aria-label={plainLabel ?? key}
                  className="m-0 inline-flex shrink-0 items-center rounded-lg border-0 bg-ink-fill p-0.5"
                >
                  {(["allow", "deny", ...(showAsk ? (["ask"] as const) : [])] as const).map(
                    (choice) => {
                      const active = action === choice;
                      const label =
                        choice === "allow" ? t`Allow` : choice === "deny" ? t`Deny` : t`Ask`;
                      return (
                        <button
                          key={choice}
                          type="button"
                          aria-pressed={active}
                          disabled={!editable}
                          onClick={() => {
                            if (!active) setRuleAction(key, choice);
                          }}
                          className={cn(
                            "focus-ring inline-flex h-6 items-center justify-center rounded-md px-2 text-xs font-medium transition-colors max-md:h-9 max-md:px-2.5 coarse:h-9 coarse:px-2.5",
                            active
                              ? "bg-card text-foreground shadow-raise dark:bg-ink-fill-strong"
                              : "text-muted-foreground hover:text-foreground",
                            !editable && "cursor-not-allowed opacity-50",
                          )}
                        >
                          {label}
                        </button>
                      );
                    },
                  )}
                </fieldset>

                <button
                  type="button"
                  disabled={!editable || held}
                  aria-label={t`Remove the rule for ${key}`}
                  onClick={() => removeRule(key)}
                  className="focus-ring grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-ink-fill hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-not-allowed disabled:opacity-30 max-md:size-11 max-md:opacity-100 coarse:size-11 coarse:opacity-100"
                >
                  <X aria-hidden className="size-3.5" />
                </button>
              </div>
              <FieldFindings findings={rowFindings} className="mb-1" />
            </div>
          );
        })}

        {rules.length === 0 ? (
          <p className="py-0.5 text-xs text-muted-foreground">
            <Trans>All tools allowed</Trans>
          </p>
        ) : null}

        <div className="mt-1 flex items-center">
          <ResponsivePicker
            title={t`Add a rule for`}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            trigger={
              <button
                type="button"
                disabled={!editable || held}
                className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11 max-md:px-2.5 coarse:min-h-11 coarse:px-2.5"
              >
                <Plus aria-hidden className="size-3" />
                <span>
                  <Trans>Add rule</Trans>
                </span>
              </button>
            }
          >
            {pickableTools.length === 0 ? (
              <ListLine density="menu">
                <Trans>Every tool already has a rule.</Trans>
              </ListLine>
            ) : (
              <ul className="flex flex-col">
                {pickableTools.map((option) => (
                  <li key={option.key}>
                    <ListRow
                      density="menu"
                      title={option.label}
                      detail={option.detail}
                      onOpen={() => {
                        setPickerOpen(false);
                        addRule(option.key);
                      }}
                    />
                  </li>
                ))}
              </ul>
            )}
          </ResponsivePicker>
        </div>

        {unaddressable ? <UnaddressableRowNotice /> : null}
      </div>
    </PropertyFieldRow>
  );
}
