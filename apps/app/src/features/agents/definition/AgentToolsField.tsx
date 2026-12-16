import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFinding } from "@meridian/contracts/agents";
import { isAgentTool, isDocumentEditCapability, TOOL_CATALOG } from "@meridian/contracts/agents";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ResponsivePicker } from "@/components/ui/responsive-menu";
import { loadedMars } from "@/lib/mars-schema";
import { cn } from "@/lib/utils";
import type { AnchoredFindings } from "./anchored-findings";
import { FieldFindings, PropertyFieldRow, UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import { readAgentToolRules, summarizeTools, type ToolAction } from "./property-summaries";
import type { WriteField } from "./use-field-write";

function toolLabel(toolKey: string): string | null {
  switch (toolKey) {
    case "*":
      return t`Everything else`;
    case "read":
      return t`Read files`;
    case "write":
      return t`Write files`;
    case "edit":
      return t`Edit files`;
    case "save_agents":
      return t`Save Agent files`;
    case "work":
      return t`Open and switch Works`;
    case "ls":
      return t`List files`;
    case "grep":
      return t`Search files`;
    case "skill":
      return t`Load skills`;
    case "ask_user":
      return t`Ask the author a question`;
    case "agent":
    case "spawn":
      return t`Call other Agents`;
    case "thread_message":
      return t`Message another chat`;
    case "thread_report":
      return t`Read a chat report`;
    case "thread_ls":
      return t`List chats`;
    case "thread_history":
      return t`Read chat history`;
    case "return_result":
      return t`Return a result`;
    case "mcp":
      return t`Use connections`;
    case "mcp_describe":
      return t`Inspect connections`;
    case "mcp_call":
      return t`Call a connection`;
    case "mcp_run":
      return t`Run a connection script`;
    case "web":
      return t`Search and fetch the web`;
    case "web_search":
      return t`Search the web`;
    case "web_fetch":
      return t`Fetch a web page`;
    case "bash":
      return t`Run shell commands`;
    default:
      return null;
  }
}

function isFlowToolKey(capability: string, action: ToolAction): boolean {
  try {
    const rule = loadedMars()?.project([{ capability, action }], "meridian-flow").rules[0];
    if (!rule) return false;
    if (rule.status === "unknown") {
      const { capability: name } = rule.rule;
      return isAgentTool(name) || isDocumentEditCapability(name);
    }
    return rule.status !== "absent";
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

  const existingKeys = new Set(rules.map(([key]) => key));
  const pickableTools = ["*", ...TOOL_CATALOG].filter((key) => !existingKeys.has(key));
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
          const isFlow = isFlowToolKey(key, action);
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
                {pickableTools.map((toolKey) => {
                  const label = toolLabel(toolKey) ?? toolKey;
                  return (
                    <li key={toolKey}>
                      <ListRow
                        density="menu"
                        title={label}
                        detail={toolKey !== "*" ? toolKey : undefined}
                        onOpen={() => {
                          setPickerOpen(false);
                          addRule(toolKey);
                        }}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
          </ResponsivePicker>
        </div>

        {unaddressable ? <UnaddressableRowNotice /> : null}
      </div>
    </PropertyFieldRow>
  );
}
