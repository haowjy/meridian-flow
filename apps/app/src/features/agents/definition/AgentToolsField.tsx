import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import type { ToolCatalog } from "@meridian-flow/mars-schema";
import { Plus, Wrench, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ResponsivePicker } from "@/components/ui/responsive-menu";
import { loadedMars } from "@/lib/mars-schema";
import { cn } from "@/lib/utils";
import { toolLabel } from "../tool-label";
import type { AnchoredFindings } from "./anchored-findings";
import {
  DefinitionPropertyRow,
  FieldFindings,
  PROPERTY_ICON_CLASS,
  UnaddressableRowNotice,
} from "./DefinitionRow";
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

function projectRule(capability: string, action: ToolAction) {
  try {
    return loadedMars()?.project([{ capability, action }], "meridian-flow").rules[0];
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "input.invalid")
      return undefined;
    throw error;
  }
}

function isFlowToolKey(capability: string, action: ToolAction, nativeTools: ReadonlySet<string>) {
  const rule = projectRule(capability, action);
  return (
    rule &&
    rule.status !== "absent" &&
    (rule.status !== "unknown" || nativeTools.has(rule.rule.capability))
  );
}

export function AgentToolsField({
  reading,
  findings,
  editable,
  held,
  open,
  onToggle,
  labelDescription,
  onRemove,
  flashed,
  write,
}: {
  reading: ReadableDefinitionReading;
  findings: AnchoredFindings;
  editable: boolean;
  held: boolean;
  open: boolean;
  onToggle: () => void;
  labelDescription?: string;
  onRemove?: () => void;
  flashed: boolean;
  write: WriteField;
}) {
  const rules = readAgentToolRules(reading);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draftRule, setDraftRule] = useState("");
  const [ruleError, setRuleError] = useState<string | null>(null);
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

  const addRule = (action: ToolAction) => {
    if (held || !editable) return;
    const projected = projectRule(draftRule.trim(), action);
    if (!projected || !isFlowToolKey(draftRule.trim(), action, nativeTools)) {
      setRuleError(t`Enter a Meridian Flow tool or a rule like bash(git push *).`);
      return;
    }
    const { capability, pattern } = projected.rule;
    if (
      pattern !== null &&
      !catalog?.capabilities.some((cap) => cap.name === capability && cap.takesPattern)
    ) {
      setRuleError(t`This tool doesn’t take a pattern.`);
      return;
    }
    if (
      rules.some(([key]) => {
        const existing = projectRule(key, "deny")?.rule;
        return existing?.capability === capability && existing.pattern === pattern;
      })
    ) {
      setRuleError(t`That rule already exists.`);
      return;
    }
    setRuleAction(pattern === null ? capability : `${capability}(${pattern})`, action);
    setPickerOpen(false);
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
    <DefinitionPropertyRow
      icon={<Wrench aria-hidden className={PROPERTY_ICON_CLASS} />}
      label={<Trans>Tools</Trans>}
      labelDescription={labelDescription}
      summary={summary.text}
      mutedSummary={summary.muted}
      fieldId="tools"
      open={open}
      interactive={editable}
      onToggle={onToggle}
      findings={fieldFindings}
      badgeFindings={allFindings}
      flashed={flashed}
      onRemove={onRemove}
      removeLabel={t`Remove tools`}
      removeDisabled={held}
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
                      <Trans>Not supported in Meridian Flow</Trans>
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

                {editable ? (
                  <button
                    type="button"
                    disabled={held}
                    aria-label={t`Remove the rule for ${key}`}
                    onClick={() => removeRule(key)}
                    className="focus-ring grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-ink-fill hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 disabled:cursor-not-allowed disabled:opacity-30 max-md:size-11 max-md:opacity-100 coarse:size-11 coarse:opacity-100"
                  >
                    <X aria-hidden className="size-3.5" />
                  </button>
                ) : null}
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

        {editable ? (
          <div className="mt-1 flex items-center">
            <ResponsivePicker
              title={t`Add tool rule`}
              open={pickerOpen}
              onOpenChange={(next) => {
                setPickerOpen(next);
                if (next) {
                  setDraftRule("");
                  setRuleError(null);
                }
              }}
              trigger={
                <button
                  type="button"
                  disabled={held}
                  className="focus-ring inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11 max-md:px-2.5 coarse:min-h-11 coarse:px-2.5"
                >
                  <Plus aria-hidden className="size-3" />
                  <span>
                    <Trans>Add rule</Trans>
                  </span>
                </button>
              }
            >
              <form
                className="flex shrink-0 flex-col gap-1.5 px-1 pb-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  addRule("deny");
                }}
              >
                <Input
                  aria-label={t`Tool or scoped rule`}
                  aria-invalid={ruleError ? true : undefined}
                  value={draftRule}
                  onChange={(event) => {
                    setDraftRule(event.target.value);
                    setRuleError(null);
                  }}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  placeholder="bash(git push *)"
                  className="font-mono"
                />
                {ruleError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {ruleError}
                  </p>
                ) : null}
                <div className="flex justify-end gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!draftRule.trim()}
                    onClick={() => addRule("allow")}
                  >
                    <Trans>Allow</Trans>
                  </Button>
                  <Button type="submit" size="sm" disabled={!draftRule.trim()}>
                    <Trans>Deny</Trans>
                  </Button>
                </div>
              </form>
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
                          setDraftRule(option.key);
                          setRuleError(null);
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </ResponsivePicker>
          </div>
        ) : null}

        {unaddressable ? <UnaddressableRowNotice /> : null}
      </div>
    </DefinitionPropertyRow>
  );
}
