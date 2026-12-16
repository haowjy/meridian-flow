import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { formatAddress } from "@meridian/contracts/address";
import type {
  AgentCatalogItem,
  AgentModelDefault,
  AgentsLevel,
  ReasoningLevel,
} from "@meridian/contracts/agents";
import { agentsRootOf } from "@meridian/contracts/agents";
import type { ModelOption } from "@meridian/contracts/protocol";
import { NO_OVERRIDES, type ThreadOverrides } from "@meridian/contracts/threads";
import { resolveReasoning } from "@meridian-flow/runtime/gateway";
import { AlertTriangle, ChevronRight, Download, Settings2, Star } from "lucide-react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useSharedAccountSettings } from "@/client/account/AccountSettingsProvider";
import type { AgentCatalogStatus } from "@/client/query/useAgentCatalog";
import { useThreadAgent } from "@/client/query/useAgentFiles";
import type { useModelOptions } from "@/client/query/useModelOptions";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { dropdownRowVariants } from "@/components/ui/dropdown-presentation";
import { handleListKeys } from "@/components/ui/list-keys";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { Picker, PickerSearch } from "@/components/ui/picker";
import { useSidebarTabs } from "@/features/project/shell/sidebar/sidebar-tabs-store";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { useOpenAgentFile } from "./agent-file-document";
import { openAgentImport } from "./agents-manager-store";
import type { CreationAgent } from "./creation-agent";
import { findingSentence } from "./findings";
import { ModelMark } from "./ModelMark";
import { ThreadAgentDefinition } from "./ThreadAgentDefinition";

export type AgentChoice = { agent: CreationAgent | null; overrides: ThreadOverrides };

export type AgentPickerMode =
  | {
      kind: "new";
      onChoose: (choice: AgentChoice) => void;
      rememberedOverrides?: (slug: string) => ThreadOverrides;
    }
  | {
      kind: "chat";
      threadId: string;
      onChoose: (choice: { overrides: ThreadOverrides; agent?: CreationAgent | null }) => void;
      onHandoff?: (choice: AgentChoice) => void;
    }
  | { kind: "turn"; onHandoff: (choice: AgentChoice) => void };

type AgentPickerPanelProps = {
  status: AgentCatalogStatus;
  current: { slug: string | null; overrides: ThreadOverrides; hasAgent?: boolean };
  mode: AgentPickerMode;
  modelQuery: ReturnType<typeof useModelOptions>;
  projectId: string;
  onClose: () => void;
  focusRefs: {
    search: RefObject<HTMLInputElement | null>;
    retry: RefObject<HTMLButtonElement | null>;
  };
};

type PickerAgent = Omit<AgentCatalogItem, "level"> & { level?: AgentsLevel };
const NO_AGENT_KEY = "";

function pickable(agent: PickerAgent): boolean {
  return (
    agent.slug === NO_AGENT_KEY || (!!agent.selection && agent.unavailableReasons.length === 0)
  );
}

function choiceOf({ selection, slug, name }: PickerAgent): CreationAgent | null {
  return selection ? { selection, slug, name } : null;
}

const PICKER_FOOTER_ACTION =
  "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:bg-ink-fill focus-visible:text-foreground focus-visible:outline-none";

export function AgentPickerPanel({
  status,
  current,
  mode,
  modelQuery,
  projectId,
  onClose,
  focusRefs,
}: AgentPickerPanelProps) {
  const options = modelQuery.data;
  const accountSettings = useSharedAccountSettings();
  const favAgentList = accountSettings.value.favoriteAgents ?? [];
  const favModelList = accountSettings.value.favoriteModels ?? [];
  const favAgents = new Set(favAgentList);
  const favModels = new Set(favModelList);

  const [inspectedSlug, setInspectedSlug] = useState<string | null>(null);
  const [turnDraft, setTurnDraft] = useState<{
    slug: string;
    overrides: ThreadOverrides;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [experimentalOpen, setExperimentalOpen] = useState<boolean | null>(null);
  const searchRef = focusRefs.search;
  const isPhone = usePhoneShell();
  const choicesRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const openAgentFile = useOpenAgentFile(projectId);
  const bound = useThreadAgent(mode.kind === "chat" && current.hasAgent ? mode.threadId : null);

  const currentSlug =
    current.slug ?? (current.hasAgent ? bound.data?.selection.slug : undefined) ?? NO_AGENT_KEY;
  const catalogAgents = status.agents ?? [];
  const catalogOwn = catalogAgents.find((agent) => agent.slug === currentSlug);
  const boundMatchesCurrent =
    mode.kind === "chat" && bound.data && bound.data.selection.slug === currentSlug;

  const own: PickerAgent | undefined =
    mode.kind !== "chat"
      ? undefined
      : boundMatchesCurrent && bound.data
        ? {
            ...(catalogOwn ?? { path: null, shadows: [] }),
            selection: bound.data.selection,
            slug: bound.data.selection.slug,
            name: bound.data.name,
            description: bound.data.description,
            model: bound.data.defaultModel ?? bound.data.model,
            effort:
              bound.data.defaultEffort === undefined ? bound.data.effort : bound.data.defaultEffort,
            modelDefaults: bound.data.modelDefaults ?? catalogOwn?.modelDefaults,
            nameWarnings: bound.data.nameWarnings ?? catalogOwn?.nameWarnings,
            primary: true,
            unavailableReasons: bound.data.unavailableReasons,
          }
        : catalogOwn;

  const noAgent: PickerAgent = {
    slug: NO_AGENT_KEY,
    selection: null,
    path: null,
    name: t`No Agent`,
    description: "",
    model: options?.defaultModelId ?? null,
    effort: null,
    primary: true,
    shadows: [],
    unavailableReasons: [],
  };
  const agents = [
    noAgent,
    ...(own ? [own] : []),
    ...catalogAgents.filter((agent) => agent.primary && agent.slug !== own?.slug),
  ];

  const toggleFavoriteAgent = (slug: string) => {
    const next = favAgents.has(slug)
      ? favAgentList.filter((item) => item !== slug)
      : [...favAgentList, slug];
    accountSettings.preference("favoriteAgents").change(next);
  };

  const toggleFavoriteModel = (modelId: string) => {
    const next = favModels.has(modelId)
      ? favModelList.filter((item) => item !== modelId)
      : [...favModelList, modelId];
    accountSettings.preference("favoriteModels").change(next);
  };

  const needle = query.trim().toLowerCase();
  const filtered = agents.filter(
    (agent) =>
      !needle ||
      agent.name.toLowerCase().includes(needle) ||
      agent.description.toLowerCase().includes(needle),
  );
  const starredAgents = filtered.filter((agent) => agent !== noAgent && favAgents.has(agent.slug));
  const regularAgents = filtered.filter((agent) => agent !== noAgent && !favAgents.has(agent.slug));
  const orderedAgents = [
    ...(filtered.includes(noAgent) ? [noAgent] : []),
    ...starredAgents,
    ...regularAgents,
  ];

  const activeSlug =
    mode.kind === "turn"
      ? (inspectedSlug ?? turnDraft?.slug ?? currentSlug)
      : (inspectedSlug ?? currentSlug);
  const shown =
    agents.find((agent) => agent.slug === activeSlug) ?? orderedAgents[0] ?? own ?? agents[0];

  const sameName = new Set(
    agents.map((agent) => agent.name).filter((name, index, names) => names.indexOf(name) !== index),
  );

  const overridesFor = (agent: PickerAgent): ThreadOverrides => {
    if (mode.kind === "turn") {
      return turnDraft?.slug === agent.slug ? turnDraft.overrides : NO_OVERRIDES;
    }
    if (agent.slug === currentSlug) return current.overrides;
    if (mode.kind === "new" && agent !== noAgent && mode.rememberedOverrides) {
      return mode.rememberedOverrides(agent.slug);
    }
    return NO_OVERRIDES;
  };

  const selectAgent = (agent: PickerAgent) => {
    if (mode.kind === "turn") {
      setInspectedSlug(agent.slug);
      setTurnDraft((prev) =>
        prev?.slug === agent.slug ? prev : { slug: agent.slug, overrides: NO_OVERRIDES },
      );
      return;
    }
    if (!pickable(agent)) {
      // Allow inspecting unavailable Agents to read reasons & open file without switching away.
      setInspectedSlug(agent.slug);
      return;
    }
    setInspectedSlug(null);
    if (agent.slug === currentSlug) return;
    if (mode.kind === "new") {
      const nextOverrides =
        agent === noAgent
          ? { model: current.overrides.model, effort: null }
          : (mode.rememberedOverrides?.(agent.slug) ?? NO_OVERRIDES);
      mode.onChoose({ agent: choiceOf(agent), overrides: nextOverrides });
      return;
    }
    // Open chat: swap Agent in-place cleanly (lazy rebake happens only on Send).
    mode.onChoose({
      agent: choiceOf(agent),
      overrides:
        agent === noAgent ? { model: current.overrides.model, effort: null } : NO_OVERRIDES,
    });
  };

  const adjustOverrides = (agent: PickerAgent, next: ThreadOverrides) => {
    if (mode.kind === "turn") {
      setTurnDraft({ slug: agent.slug, overrides: next });
      return;
    }
    if (mode.kind === "new") {
      if (!pickable(agent)) return;
      if (agent.slug === currentSlug && sameOverrides(next, current.overrides)) return;
      mode.onChoose({ agent: choiceOf(agent), overrides: next });
      return;
    }
    // Open chat: allow editing model/effort even if the currently bound Agent is unavailable (#1626).
    const isCurrentBound = agent.slug === currentSlug;
    if (!isCurrentBound && !pickable(agent)) return;
    if (isCurrentBound && sameOverrides(next, current.overrides)) return;
    mode.onChoose({
      overrides: next,
      ...(!isCurrentBound && pickable(agent) ? { agent: choiceOf(agent) } : {}),
    });
  };

  const onHandoff = mode.kind === "new" ? undefined : mode.onHandoff;
  const startNewChatWithShown =
    onHandoff && pickable(shown)
      ? () => {
          onHandoff({ agent: choiceOf(shown), overrides: overridesFor(shown) });
          onClose();
        }
      : undefined;

  const overrides = overridesFor(shown);
  const runsOn = overrides.model ?? shown.model;
  const option = (id: string | null) =>
    id ? options?.models.find((model) => model.id === id) : undefined;
  const selected = option(runsOn);
  const settled =
    shown === own && bound.data?.overrides && sameOverrides(overrides, bound.data.overrides)
      ? bound.data
      : undefined;
  const runsOnOption = settled
    ? option(settled.model)
    : selected?.available
      ? selected
      : option(shown.model);

  const defaultEffortFor = (model: ModelOption | undefined): ReasoningLevel | null => {
    const row = shown.modelDefaults?.find((entry) => entry.model === model?.id);
    return row ? row.effort : shown.effort;
  };
  const awaitsBinding = shown === own && bound.isPending && !catalogOwn;
  const bindingFailed = shown === own && bound.isError && !catalogOwn;
  const levels = options?.reasoningLevels ?? [];
  const ownLevel = settledReasoning(defaultEffortFor(runsOnOption), runsOnOption, levels);
  const thinksAt = settled
    ? settledReasoning(settled.effort, runsOnOption, levels)
    : overrides.effort === null
      ? ownLevel
      : settledReasoning(overrides.effort, runsOnOption, levels);

  const canEditModels = pickable(shown) || (mode.kind === "chat" && shown.slug === currentSlug);

  const renderAgentRow = (agent: PickerAgent) => {
    const isSelected = agent.slug === shown.slug;
    const isCurrent = agent.slug === currentSlug;
    if (agent === noAgent) {
      return (
        <li key={agent.slug} data-agent={agent.slug}>
          <ListRow
            density="menu"
            controlProps={{ role: "option", "aria-selected": isSelected }}
            title={agent.name}
            current={isCurrent}
            selected={isSelected}
            onOpen={() => selectAgent(agent)}
          />
        </li>
      );
    }
    const fav = favAgents.has(agent.slug);
    const firstWarning = agent.nameWarnings?.[0];
    const unusable = !pickable(agent);
    return (
      <li key={agent.slug} data-agent={agent.slug} className="group/agent relative">
        <div
          role="option"
          tabIndex={0}
          data-list-item=""
          aria-selected={isSelected}
          aria-current={isCurrent || undefined}
          aria-describedby={unusable ? `agent-unusable-${agent.slug}` : undefined}
          className={cn(
            dropdownRowVariants({ selected: isSelected }),
            "h-auto cursor-pointer items-start gap-1.5 py-1.5 coarse:h-auto coarse:min-h-11",
          )}
          onClick={() => selectAgent(agent)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              selectAgent(agent);
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  "truncate text-sm leading-tight font-medium text-foreground",
                  unusable && "text-muted-foreground line-through",
                )}
              >
                {agent.name}
              </span>
              {sameName.has(agent.name) ? (
                <span className="truncate text-[11px] text-muted-foreground">
                  {fileName(agent)}
                </span>
              ) : null}
              {firstWarning ? (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-warning"
                  title={findingSentence(firstWarning)}
                />
              ) : null}
            </div>
            {agent.description ? (
              <div className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                {agent.description}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            aria-pressed={fav}
            aria-label={fav ? t`Remove ${agent.name} from favorites` : t`Favorite ${agent.name}`}
            title={fav ? t`Remove favorite` : t`Favorite`}
            className={cn(
              "inline-flex size-5.5 shrink-0 items-center justify-center rounded-sm transition-opacity hover:bg-ink-fill-strong focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus",
              fav
                ? "text-warning opacity-100"
                : "text-muted-foreground opacity-0 group-hover/agent:opacity-100 group-focus-within/agent:opacity-100 hover:text-foreground",
            )}
            onClick={(event) => {
              event.stopPropagation();
              toggleFavoriteAgent(agent.slug);
            }}
          >
            <Star aria-hidden className={cn("size-3.5!", fav && "fill-current")} />
          </button>
        </div>
      </li>
    );
  };

  return (
    <Picker>
      <div className="@container/agents flex min-h-0 shrink flex-col overflow-hidden">
        <div className="flex h-[min(36rem,calc(100svh-8rem))] max-h-full min-h-0 flex-col @[24rem]/agents:grid @[24rem]/agents:h-[min(28.5rem,calc(100svh-10rem))] @[24rem]/agents:grid-cols-[210px_minmax(0,1fr)] @[28rem]/agents:grid-cols-[232px_minmax(0,1fr)] @[38rem]/agents:grid-cols-[264px_minmax(0,1fr)]">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: routes the list's arrow keys; the rows are the controls. */}
          <div
            ref={listRef}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" && event.target instanceof HTMLElement) {
                if (!event.target.closest("li[data-agent]")) return;
                event.preventDefault();
                focusCurrent(choicesRef.current);
                return;
              }
              handleListKeys(event);
            }}
            className="flex min-h-0 flex-1 flex-col border-b border-border-subtle bg-card @[24rem]/agents:border-r @[24rem]/agents:border-b-0"
          >
            <div className="shrink-0 px-1.5 pt-1.5">
              <PickerSearch
                ref={searchRef}
                value={query}
                onChange={(value) => {
                  setQuery(value);
                }}
                onSubmit={() => {
                  const first = needle ? orderedAgents.find(pickable) : undefined;
                  if (first) selectAgent(first);
                }}
                label={t`Find an Agent`}
              />
            </div>

            <div className="app-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {status.status === "error" ? (
                <InlineErrorRow
                  message={t`Couldn't load Agents.`}
                  onRetry={status.refetch}
                  retryRef={focusRefs.retry}
                />
              ) : status.status === "loading" ? (
                <ListLine density="menu" status>
                  <Trans>Loading Agents…</Trans>
                </ListLine>
              ) : null}
              {orderedAgents.length === 0 ? (
                <ListLine density="menu" status>
                  {t`No Agents match “${query.trim()}”.`}
                </ListLine>
              ) : (
                <ul aria-label={t`Agents`} className="flex flex-col gap-0.5">
                  {filtered.includes(noAgent) ? renderAgentRow(noAgent) : null}
                  {starredAgents.map(renderAgentRow)}
                  {starredAgents.length > 0 && regularAgents.length > 0 ? (
                    <li aria-hidden className="mx-1.5 my-1.5 h-px bg-border-subtle" />
                  ) : null}
                  {regularAgents.map(renderAgentRow)}
                </ul>
              )}
            </div>

            <div className="flex shrink-0 flex-col gap-0.5 border-t border-border-subtle px-2 py-1.5">
              <button
                type="button"
                className={PICKER_FOOTER_ACTION}
                onClick={() => {
                  onClose();
                  openAgentImport(projectId, "project");
                }}
              >
                <Download aria-hidden className="size-3.5 shrink-0" />
                <span>
                  <Trans>Import Agents and skills</Trans>
                </span>
              </button>
              {isPhone ? null : (
                <button
                  type="button"
                  className={PICKER_FOOTER_ACTION}
                  onClick={() => {
                    onClose();
                    useSidebarTabs.getState().reveal("agents");
                  }}
                >
                  <Settings2 aria-hidden className="size-3.5 shrink-0" />
                  <span>
                    <Trans>Manage Agents</Trans>
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
            <AgentDetailHeader
              key={shown.slug}
              agent={shown}
              thisChat={mode.kind === "chat" && shown === own ? mode.threadId : null}
              onStartNewChat={startNewChatWithShown}
              onOpenFile={
                shown.path && shown.level
                  ? () => {
                      const level = shown.level;
                      const path = shown.path;
                      if (!level || !path) return;
                      onClose();
                      openAgentFile(level, path);
                    }
                  : null
              }
            />

            {/* biome-ignore lint/a11y/noStaticElementInteractions: routes the choices' arrow keys; its rows are the controls. */}
            <div
              ref={choicesRef}
              onKeyDown={(event) => {
                handleListKeys(event);
                if (event.key === "ArrowLeft" && !event.defaultPrevented) {
                  event.preventDefault();
                  listRef.current
                    ?.querySelector<HTMLElement>(
                      `li[data-agent="${CSS.escape(shown.slug)}"] [data-list-item]`,
                    )
                    ?.focus();
                  return;
                }
                if (event.key === "ArrowUp" || event.key === "ArrowDown") event.preventDefault();
              }}
              className="flex min-h-0 min-w-0 flex-1 flex-col"
            >
              {bindingFailed ? (
                <div className="p-2.5">
                  <InlineErrorRow
                    message={t`Couldn't load what this chat runs.`}
                    onRetry={() => void bound.refetch()}
                  />
                </div>
              ) : awaitsBinding ? (
                <div className="p-2.5">
                  <ListLine density="menu" status>
                    <Trans>Loading models…</Trans>
                  </ListLine>
                </div>
              ) : canEditModels ? (
                <>
                  <ModelChoices
                    agent={shown}
                    runsOn={runsOn}
                    models={options?.models ?? null}
                    favoriteModels={favModels}
                    onToggleFavoriteModel={toggleFavoriteModel}
                    failed={modelQuery.isError}
                    onRetry={() => void modelQuery.refetch()}
                    experimentalOpen={experimentalOpen}
                    onExperimentalOpen={setExperimentalOpen}
                    onChoose={(id) => {
                      const next = option(id);
                      const effort =
                        overrides.effort && settledReasoning(overrides.effort, next, levels);
                      const model = id === shown.model ? null : id;
                      const nextDefault =
                        settledReasoning(defaultEffortFor(next), next, levels) ??
                        defaultEffortOfModel(next?.efforts ?? []);
                      adjustOverrides(shown, {
                        model,
                        effort: effort === nextDefault ? null : (effort as ReasoningLevel | null),
                      });
                    }}
                  />
                  <ThinkingBar
                    model={runsOnOption}
                    own={ownLevel}
                    thinksAt={thinksAt}
                    onChoose={(level) =>
                      adjustOverrides(shown, {
                        ...overrides,
                        effort: level as ReasoningLevel | null,
                      })
                    }
                  />
                </>
              ) : (
                <Unusable
                  agent={shown}
                  onOpenFile={() => {
                    if (!shown.path || !shown.level) return;
                    onClose();
                    openAgentFile(shown.level, shown.path);
                  }}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </Picker>
  );
}

function focusCurrent(pane: HTMLElement | null) {
  const controls = [
    ...(pane?.querySelectorAll<HTMLElement>(
      "[data-list-item]:not(:disabled), button:not(:disabled)",
    ) ?? []),
  ].filter((control) => control.checkVisibility());
  (controls.find((control) => control.getAttribute("aria-current")) ?? controls[0])?.focus();
}

function AgentDetailHeader({
  agent,
  thisChat,
  onStartNewChat,
  onOpenFile,
}: {
  agent: PickerAgent;
  thisChat: string | null;
  onStartNewChat: (() => void) | undefined;
  onOpenFile: (() => void) | null;
}) {
  const warnings = agent.nameWarnings ?? [];
  const firstWarning = warnings[0];
  const unusableBound = thisChat !== null && !pickable(agent);

  return (
    <div
      className="shrink-0 border-b border-border-subtle px-3.5 pt-3 pb-2.5"
      title={agent.path && agent.level ? fileAddress(agent) : undefined}
    >
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <span className="truncate text-sm font-semibold text-foreground">{agent.name}</span>
          {thisChat ? (
            <ThreadAgentDefinition threadId={thisChat} />
          ) : onOpenFile ? (
            <button
              type="button"
              className="shrink-0 text-xs font-medium text-jade-text underline-offset-2 hover:underline"
              onClick={onOpenFile}
            >
              <Trans>View definition</Trans>
            </button>
          ) : null}
        </div>
        {onStartNewChat ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 shrink-0 px-2.5 text-xs font-medium"
            onClick={onStartNewChat}
          >
            <Trans>Start new chat</Trans>
          </Button>
        ) : null}
      </div>

      {agent.description ? (
        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {agent.description}
        </p>
      ) : null}

      {firstWarning ? (
        <div
          role="status"
          className="mt-2 flex items-center justify-between gap-2 rounded-md border border-warning/35 bg-warning-tint px-2.5 py-1.5 text-xs text-warning-ink"
          title={warnings.map(findingSentence).join("\n")}
        >
          <div className="flex min-w-0 items-start gap-1.5">
            <AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0" />
            <span className="min-w-0 break-words">{findingSentence(firstWarning)}</span>
          </div>
          {onOpenFile ? (
            <button
              type="button"
              className="shrink-0 text-xs font-medium text-jade-text underline-offset-2 hover:underline"
              onClick={onOpenFile}
            >
              <Trans>Open file</Trans>
            </button>
          ) : null}
        </div>
      ) : null}

      {unusableBound && agent.unavailableReasons.length > 0 ? (
        <div
          role="status"
          className="mt-2 flex items-center justify-between gap-2 rounded-md border border-warning/35 bg-warning-tint px-2.5 py-1.5 text-xs text-warning-ink"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{agent.unavailableReasons[0]}</span>
          </div>
          {onOpenFile ? (
            <button
              type="button"
              className="shrink-0 text-xs font-medium text-jade-text underline-offset-2 hover:underline"
              onClick={onOpenFile}
            >
              <Trans>Open file</Trans>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Unusable({ agent, onOpenFile }: { agent: PickerAgent; onOpenFile: () => void }) {
  return (
    <div id={`agent-unusable-${agent.slug}`} className="flex flex-col gap-1.5 px-3.5 pt-3 text-sm">
      <p className="text-muted-foreground">
        <Trans>Can't be used right now.</Trans>
      </p>
      <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        {agent.unavailableReasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      {agent.path && agent.level ? (
        <button
          type="button"
          className="self-start text-xs font-medium text-jade-text underline-offset-2 hover:underline"
          onClick={onOpenFile}
        >
          {t`Open ${fileName(agent)}`}
        </button>
      ) : null}
    </div>
  );
}

type ModelEntry = {
  option: ModelOption;
  when: string | null;
  isDefault: boolean;
};

function sortStarredFirst<T>(items: readonly T[], isFav: (item: T) => boolean): T[] {
  return [...items.filter(isFav), ...items.filter((item) => !isFav(item))];
}

function buildOwnModelEntries(agent: PickerAgent, models: readonly ModelOption[]): ModelEntry[] {
  const byId = new Map(models.map((m) => [m.id, m]));
  const rawDefaults: AgentModelDefault[] = agent.modelDefaults ?? [];
  const entries: ModelEntry[] = [];
  const seen = new Set<string>();

  if (agent.model) {
    const opt = byId.get(agent.model);
    if (opt) {
      const matching = rawDefaults.find((entry) => entry.model === agent.model);
      entries.push({ option: opt, when: matching?.when ?? null, isDefault: true });
      seen.add(opt.id);
    }
  }

  for (const entry of rawDefaults) {
    if (seen.has(entry.model)) continue;
    const opt = byId.get(entry.model);
    if (!opt) continue;
    entries.push({ option: opt, when: entry.when ?? null, isDefault: entry.model === agent.model });
    seen.add(opt.id);
  }

  return entries;
}

function ModelChoices({
  agent,
  runsOn,
  models,
  favoriteModels,
  onToggleFavoriteModel,
  failed,
  onRetry,
  experimentalOpen,
  onExperimentalOpen,
  onChoose,
}: {
  agent: PickerAgent;
  runsOn: string | null;
  models: ModelOption[] | null;
  favoriteModels: ReadonlySet<string>;
  onToggleFavoriteModel: (id: string) => void;
  failed: boolean;
  onRetry: () => void;
  experimentalOpen: boolean | null;
  onExperimentalOpen: (open: boolean) => void;
  onChoose: (id: string) => void;
}) {
  const listRef = useRef<HTMLElement | null>(null);
  const noteId = useId();
  const [hasMoreBelow, setHasMoreBelow] = useState(false);

  const updateScrollCue = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setHasMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 8);
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTop = 0;
    list.querySelector("[aria-selected='true']")?.scrollIntoView({ block: "nearest" });
    updateScrollCue();
  }, [agent.slug, models === null, updateScrollCue]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const frame = requestAnimationFrame(updateScrollCue);
    const observer = new ResizeObserver(updateScrollCue);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [experimentalOpen, models?.length, agent.slug, updateScrollCue]);

  if (!models)
    return (
      <div className="p-2.5">
        {failed ? (
          <InlineErrorRow message={t`Couldn't load models.`} onRetry={onRetry} />
        ) : (
          <ListLine density="menu" status>
            <Trans>Loading models…</Trans>
          </ListLine>
        )}
      </div>
    );

  const ownEntries = sortStarredFirst(buildOwnModelEntries(agent, models), (entry) =>
    favoriteModels.has(entry.option.id),
  );
  const defaultLabel = agent.slug === NO_AGENT_KEY ? t`Flow default` : t`${agent.name} models`;
  const ownIds = new Set(ownEntries.map((entry) => entry.option.id));
  const pinned = (option: ModelOption) => option.id === agent.model || option.id === runsOn;
  const remaining = models.filter(
    (option) => !ownIds.has(option.id) && (option.newest || pinned(option)),
  );
  const otherPrimary = sortStarredFirst(
    remaining.filter((option) => option.tier === "primary"),
    (option) => favoriteModels.has(option.id),
  );
  const experimental = sortStarredFirst(
    remaining.filter((option) => option.tier === "experimental"),
    (option) => favoriteModels.has(option.id),
  );
  const open = experimentalOpen ?? experimental.some((option) => option.id === runsOn);

  const renderModelRow = (option: ModelOption, when: string | null, isDefault: boolean) => {
    const selected = option.id === runsOn;
    const fav = favoriteModels.has(option.id);
    const disabled = !option.available;
    return (
      <li key={option.id} className="group/model">
        <div
          role="option"
          tabIndex={disabled ? -1 : 0}
          data-list-item={disabled ? undefined : ""}
          aria-selected={selected}
          aria-current={selected || undefined}
          aria-disabled={disabled || undefined}
          className={cn(
            dropdownRowVariants({ interactive: !disabled, selected: !disabled && selected }),
            "h-auto items-start py-1.5 coarse:h-auto coarse:min-h-11",
            disabled ? "pointer-events-none opacity-50" : "cursor-pointer",
          )}
          onClick={() => {
            if (!disabled) onChoose(option.id);
          }}
          onKeyDown={(event) => {
            if (!disabled && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              onChoose(option.id);
            }
          }}
        >
          <span className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center text-foreground">
            <ModelMark maker={option.maker} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">{option.name}</span>
              {isDefault ? (
                <span className="shrink-0 text-[11px] font-medium text-jade-text">
                  <Trans>Default</Trans>
                </span>
              ) : null}
              {option.available && option.byoProvider === "openrouter" ? (
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  <Trans>OpenRouter</Trans>
                </span>
              ) : option.available && option.byoProvider !== null ? (
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  <Trans>Own key</Trans>
                </span>
              ) : null}
            </div>
            {when ? (
              <div className="mt-0.5 text-xs leading-snug text-muted-foreground">{when}</div>
            ) : null}
          </div>
          <button
            type="button"
            aria-pressed={fav}
            aria-label={fav ? t`Remove ${option.name} from favorites` : t`Favorite ${option.name}`}
            title={fav ? t`Remove favorite` : t`Favorite`}
            className={cn(
              "inline-flex size-5.5 shrink-0 items-center justify-center rounded-sm transition-opacity hover:bg-ink-fill-strong focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus",
              fav
                ? "text-warning opacity-100"
                : "text-muted-foreground opacity-0 group-hover/model:opacity-100 group-focus-within/model:opacity-100 hover:text-foreground",
            )}
            onClick={(event) => {
              event.stopPropagation();
              onToggleFavoriteModel(option.id);
            }}
          >
            <Star aria-hidden className={cn("size-3.5!", fav && "fill-current")} />
          </button>
        </div>
      </li>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section
        ref={listRef}
        aria-label={t`Models`}
        onScroll={updateScrollCue}
        className="app-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 pt-2 pb-4"
      >
        {runsOn && !runsAvailable(models, runsOn) ? (
          <p className="px-2 pb-1.5 text-xs text-muted-foreground">
            {t`${modelName(models, runsOn)} isn't available now, so replies use ${agent.model ? modelName(models, agent.model) : t`the default model`}.`}
          </p>
        ) : null}

        {ownEntries.length > 0 ? (
          <>
            <div className="px-2 pt-0.5 pb-1 text-[11px] font-semibold text-muted-foreground">
              {defaultLabel}
            </div>
            <ul aria-label={defaultLabel} className="flex flex-col gap-0.5">
              {ownEntries.map((entry) => renderModelRow(entry.option, entry.when, entry.isDefault))}
            </ul>
            {otherPrimary.length > 0 ? (
              <>
                <div className="px-2 pt-2.5 pb-1 text-[11px] font-semibold text-muted-foreground">
                  <Trans>Other models</Trans>
                </div>
                <ul aria-label={t`Other models`} className="flex flex-col gap-0.5">
                  {otherPrimary.map((option) => renderModelRow(option, null, false))}
                </ul>
              </>
            ) : null}
          </>
        ) : (
          <ul aria-label={t`Models`} className="flex flex-col gap-0.5">
            {otherPrimary.map((option) => renderModelRow(option, null, false))}
          </ul>
        )}

        {experimental.length > 0 ? (
          <>
            <button
              type="button"
              aria-expanded={open}
              aria-describedby={open ? noteId : undefined}
              className="mt-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:bg-ink-fill focus-visible:text-foreground focus-visible:outline-none"
              onClick={() => {
                const next = !open;
                onExperimentalOpen(next);
                if (next) {
                  requestAnimationFrame(() => {
                    const el = listRef.current;
                    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                  });
                }
              }}
            >
              <ChevronRight
                aria-hidden
                className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
              />
              <span>
                <Trans>Experimental models</Trans>
              </span>
            </button>
            {open ? (
              <>
                <div
                  id={noteId}
                  role="note"
                  className="mx-1 my-1 flex items-center gap-1.5 rounded-md border border-warning/35 bg-warning-tint px-2 py-1 text-[11.5px] text-warning-ink"
                >
                  <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">
                    <Trans>Less tested, so replies may be less reliable.</Trans>
                  </span>
                </div>
                <ul aria-label={t`Experimental models`} className="flex flex-col gap-0.5">
                  {experimental.map((option) => renderModelRow(option, null, false))}
                </ul>
              </>
            ) : null}
          </>
        ) : null}
      </section>

      <div
        aria-hidden
        className={cn(
          "pointer-events-none flex shrink-0 justify-end px-3 pb-1 transition-opacity",
          hasMoreBelow ? "opacity-100" : "opacity-0",
        )}
      >
        <span className="rounded-full border border-border-subtle bg-card px-2 py-0.5 text-[10.5px] font-medium text-muted-foreground shadow-raise">
          <Trans>More models ↓</Trans>
        </span>
      </div>
    </div>
  );
}

function defaultEffortOfModel(efforts: readonly string[]): string | null {
  if (efforts.length === 0) return null;
  if (efforts.includes("medium")) return "medium";
  if (efforts.includes("high")) return "high";
  const nonOff = efforts.find((level) => level !== "none");
  return nonOff ?? efforts[0] ?? null;
}

function ThinkingBar({
  model,
  own,
  thinksAt,
  onChoose,
}: {
  model: ModelOption | undefined;
  own: string | null;
  thinksAt: string | null;
  onChoose: (level: string | null) => void;
}) {
  if (!model || model.efforts.length === 0) return null;
  const defaultLevel = own ?? defaultEffortOfModel(model.efforts);
  const activeLevel = thinksAt ?? defaultLevel;

  return (
    <div className="flex shrink-0 items-center justify-between gap-2.5 border-t border-border-subtle bg-card px-3.5 py-2.5">
      <span className="whitespace-nowrap text-xs font-medium text-muted-foreground">
        <Trans>Thinking</Trans>
      </span>
      <fieldset
        aria-label={t`Thinking level`}
        className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
      >
        {model.efforts.map((level) => {
          const active = level === activeLevel;
          const isDefault = level === defaultLevel;
          return (
            <button
              key={level}
              type="button"
              data-list-item={active ? "" : undefined}
              aria-pressed={active}
              className={cn(
                "inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-focus",
                active
                  ? "bg-ink-fill-strong text-foreground"
                  : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
              )}
              onClick={() => onChoose(isDefault ? null : level)}
            >
              <span>{reasoningName(level)}</span>
              {isDefault ? (
                <span className="text-[10.5px] font-medium text-jade-text">
                  <Trans>Default</Trans>
                </span>
              ) : null}
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}

function settledReasoning(
  requested: string | null,
  model: ModelOption | undefined,
  levels: readonly string[],
): string | null {
  if (!requested) return null;
  if (!model) return requested;
  const settled = resolveReasoning(requested, { efforts: model.efforts }, levels);
  return settled === "default" ? null : settled.effort;
}

function sameOverrides(a: ThreadOverrides, b: ThreadOverrides): boolean {
  return a.model === b.model && a.effort === b.effort;
}

export function runsAvailable(models: readonly ModelOption[], id: string): boolean {
  return models.some((option) => option.id === id && option.available);
}

export function reasoningName(level: string): string {
  switch (level) {
    case "none":
      return t`Off`;
    case "minimal":
      return t`Minimal`;
    case "low":
      return t`Low`;
    case "medium":
      return t`Medium`;
    case "high":
      return t`High`;
    case "xhigh":
      return t`Extra high`;
    case "max":
      return t`Max`;
    default:
      return level;
  }
}

export function modelName(models: readonly ModelOption[] | null, id: string): string {
  return models?.find((option) => option.id === id)?.name ?? id;
}

function fileName(agent: PickerAgent): string {
  return agent.path?.split("/").pop() ?? agent.slug;
}

function fileAddress(agent: PickerAgent): string {
  if (!agent.level || !agent.path) return fileName(agent);
  const root = agentsRootOf(agent.level);
  return formatAddress({ mount: { kind: root.scheme }, path: `${root.path}/${agent.path}` });
}
