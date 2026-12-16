import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type AgentFinding, type AgentsLevel, shownFindings } from "@meridian/contracts/agents";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Bot,
  ExternalLink,
  GitBranch,
  Loader2,
  Plug,
} from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useAccountId } from "@/client/account/account-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { cn } from "@/lib/utils";
import {
  type AgentImportPhase,
  backToImportPaste,
  cancelImportInspect,
  compactSourceLabel,
  type ImportReview,
  type InspectSuccess,
  inspectImportUrl,
  leftOutReason,
  runAgentImport,
  setImportLevel,
  setImportUrl,
  toggleImportItem,
} from "./agents-manager-store";
import { SentenceList } from "./FindingsChip";
import { findingSentence, groupedFindings } from "./findings";
import { PaneScrollBody } from "./PackageOverviewPane";

const WRITING_PACK_URL = "https://github.com/haowjy/creative-writing-skills";

function hasMcpOrHooksLeftOut(leftOut: InspectSuccess["leftOut"]): boolean {
  return leftOut.some(
    (entry) => entry.reason === "mcp-not-run" || entry.reason === "hooks-not-run",
  );
}

export function PackageImportPane({
  projectId,
  canEditSpace,
  phase,
  onClose,
}: {
  projectId: string;
  canEditSpace: boolean;
  phase: AgentImportPhase;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const accountId = useAccountId();

  if (phase.kind === "paste" || phase.kind === "inspecting") {
    return (
      <PasteStep
        url={phase.url}
        error={phase.kind === "paste" ? phase.error : null}
        inspecting={phase.kind === "inspecting"}
        onUrlChange={(value) => setImportUrl(projectId, value)}
        onSubmit={(value) => void inspectImportUrl(projectId, value, { canEditSpace })}
        onCancel={() => cancelImportInspect(projectId)}
      />
    );
  }

  return (
    <ReviewStep
      phase={phase}
      projectId={projectId}
      canEditSpace={canEditSpace}
      onBack={() => backToImportPaste(projectId)}
      onSelectPlugin={(plugin) =>
        void inspectImportUrl(projectId, phase.url, { plugin, canEditSpace })
      }
      onToggleItem={(sourcePath) => toggleImportItem(projectId, sourcePath)}
      onLevelChange={(level) => setImportLevel(projectId, level, canEditSpace)}
      onImport={() => void runAgentImport(projectId, queryClient, accountId)}
      onClose={onClose}
    />
  );
}

function PasteStep({
  url,
  error,
  inspecting,
  onUrlChange,
  onSubmit,
  onCancel,
}: {
  url: string;
  error: string | null;
  inspecting: boolean;
  onUrlChange: (url: string) => void;
  onSubmit: (url: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!inspecting) inputRef.current?.focus();
  }, [inspecting]);

  return (
    <PaneScrollBody>
      <header className="mb-5 @[40rem]/agents-manager:pr-8">
        <h2 className={role.sectionHeading}>
          <Trans>Import from GitHub</Trans>
        </h2>
      </header>

      <form
        className="flex max-w-xl flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!inspecting && url.trim()) onSubmit(url);
        }}
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="text-sm font-medium text-foreground">
            <Trans>GitHub URL</Trans>
          </label>
          <div className="flex items-center gap-2">
            <Input
              ref={inputRef}
              id={inputId}
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="https://github.com/owner/repo"
              value={url}
              disabled={inspecting}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className="h-10 flex-1"
              onChange={(event) => onUrlChange(event.target.value)}
              onPaste={(event) => {
                if (inspecting) return;
                const pasted = event.clipboardData.getData("text");
                if (!pasted.trim()) return;
                const target = event.currentTarget;
                const replacesAll =
                  target.selectionStart === 0 && target.selectionEnd === target.value.length;
                if (!replacesAll) return;
                event.preventDefault();
                onUrlChange(pasted);
                onSubmit(pasted);
              }}
            />
            <Button type="submit" className="h-10 shrink-0" disabled={inspecting || !url.trim()}>
              {inspecting ? (
                <>
                  <Loader2 aria-hidden className="size-4 animate-spin" />
                  <Trans>Checking…</Trans>
                </>
              ) : (
                <Trans>Continue</Trans>
              )}
            </Button>
          </div>
          {error ? (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {inspecting ? (
            <div>
              <Button type="button" variant="quiet" size="xs" onClick={onCancel}>
                <Trans>Cancel</Trans>
              </Button>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          disabled={inspecting}
          onClick={() => {
            onUrlChange(WRITING_PACK_URL);
            onSubmit(WRITING_PACK_URL);
          }}
          className="focus-ring flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded-lg border border-border-subtle px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-ink-fill disabled:pointer-events-none disabled:opacity-50"
        >
          <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <BookOpen aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <Trans>Creative writing skills</Trans>
          </span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">
            {compactSourceLabel(WRITING_PACK_URL)}
          </span>
        </button>
      </form>
    </PaneScrollBody>
  );
}

function ReviewStep({
  phase,
  projectId,
  canEditSpace,
  onBack,
  onSelectPlugin,
  onToggleItem,
  onLevelChange,
  onImport,
  onClose,
}: {
  phase: ImportReview;
  projectId: string;
  canEditSpace: boolean;
  onBack: () => void;
  onSelectPlugin: (plugin: string) => void;
  onToggleItem: (sourcePath: string) => void;
  onLevelChange: (level: AgentsLevel) => void;
  onImport: () => void;
  onClose: () => void;
}) {
  const pluginLabelId = useId();
  const settings = useSettingsNavigation();
  const { review, selected, busy } = phase;
  const inspecting = busy?.kind === "inspect" ? busy : undefined;
  const importing = busy?.kind === "import";
  const changingPlugin = inspecting !== undefined && inspecting.plugin !== review.plugin;
  const level = inspecting?.level ?? phase.level;
  const error = busy ? null : phase.error;
  const visibleFindings = shownFindings(review.findings);
  const restrictionLost = visibleFindings.filter(
    (finding) => finding.code === "field.restriction-lost",
  );
  const detailFindings = visibleFindings.filter(
    (finding) => finding.code !== "field.restriction-lost",
  );
  const showMcpNotice = hasMcpOrHooksLeftOut(review.leftOut);
  const hasDetails =
    review.leftOut.length > 0 || detailFindings.length > 0 || review.taken.length > 0;
  const disableImport = Boolean(busy) || (review.items.length > 0 && selected.size === 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneScrollBody className="gap-4">
        <div className="flex flex-col gap-2 @[40rem]/agents-manager:pr-8">
          <div>
            <Button
              type="button"
              variant="quiet"
              size="xs"
              disabled={Boolean(busy)}
              onClick={onBack}
              className="-ml-2 text-muted-foreground"
            >
              <ArrowLeft aria-hidden className="size-3.5" />
              <Trans>Change source</Trans>
            </Button>
          </div>
          <div>
            <h2 className={cn(role.sectionHeading, "break-words")}>{review.title}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex min-w-0 items-center gap-1">
                <GitBranch aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{compactSourceLabel(phase.url)}</span>
              </span>
              {review.pin.ref ? (
                <span>{review.pin.ref}</span>
              ) : (
                <span className="font-mono text-muted-foreground/75">
                  {review.pin.commit.slice(0, 7)}
                </span>
              )}
            </div>
          </div>
        </div>

        {review.plugins.length > 1 ? (
          <div className="flex max-w-sm flex-col gap-1.5">
            <label htmlFor={pluginLabelId} className="text-xs font-medium text-muted-foreground">
              <Trans>Plugin</Trans>
            </label>
            <Select
              value={review.plugin ?? review.plugins[0]?.name}
              disabled={Boolean(busy)}
              onValueChange={onSelectPlugin}
            >
              <SelectTrigger id={pluginLabelId} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {review.plugins.map((entry) => (
                  <SelectItem key={entry.name} value={entry.name}>
                    {entry.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}

        {showMcpNotice ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-border-subtle bg-ink-fill/50 px-3.5 py-2.5 text-xs text-foreground">
            <Plug aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <p className="min-w-0 flex-1 leading-relaxed">
              <Trans>
                This package includes external tools (MCP) or scripts. Flow didn't connect or run
                them automatically. Add any tool server you trust in{" "}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    settings.open("connections");
                  }}
                  className="focus-ring inline rounded-sm font-medium text-jade-text hover:underline"
                >
                  Settings → Connections
                </button>
                .
              </Trans>
            </p>
          </div>
        ) : null}

        {restrictionLost.length > 0 ? (
          <div
            role="alert"
            className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning-tint px-3.5 py-2.5 text-xs text-warning-ink"
          >
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
              <Trans>Restriction not carried over</Trans>
            </div>
            <ul className="space-y-1 pl-5">
              {restrictionLost.map((finding, index) => (
                <li key={`${finding.file}-${index}`} className="list-disc break-words">
                  <span className="font-medium">{finding.file}:</span> {findingSentence(finding)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {review.dependencies.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>
              <Trans>Dependencies:</Trans>
            </span>
            <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {review.dependencies.map((dependency) => {
                const label = dependency.title || dependency.name;
                return (
                  <li key={dependency.name}>
                    {dependency.url ? (
                      <a
                        href={
                          /^https?:\/\//i.test(dependency.url)
                            ? dependency.url
                            : `https://${dependency.url}`
                        }
                        target="_blank"
                        rel="noreferrer"
                        className="focus-ring inline-flex items-center gap-1 rounded-sm font-medium text-foreground hover:text-jade-text hover:underline"
                      >
                        <span>{label}</span>
                        <ExternalLink aria-hidden className="size-3 shrink-0 opacity-60" />
                      </a>
                    ) : (
                      <span className="font-medium text-foreground">{label}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {review.items.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">
            <Trans>Flow found no Agents or skills it can read here.</Trans>
          </p>
        ) : (
          <div className={cn("flex flex-col gap-1.5", inspecting && "opacity-60")}>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {selected.size === review.items.length
                  ? plural(review.items.length, { one: "# item", other: "# items" })
                  : t`${selected.size} of ${review.items.length} selected`}
              </span>
              {inspecting ? (
                <span className="inline-flex items-center gap-1">
                  <Loader2 aria-hidden className="size-3 animate-spin" />
                  <Trans>Checking…</Trans>
                </span>
              ) : null}
            </div>
            <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
              {review.items.map((item) => {
                const checked = selected.has(item.sourcePath);
                const Icon = item.kind === "agent" ? Bot : BookOpen;
                return (
                  <li key={item.sourcePath}>
                    <label className="flex min-h-10 cursor-pointer items-start gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-ink-fill coarse:min-h-11">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={Boolean(busy)}
                        onChange={() => onToggleItem(item.sourcePath)}
                        className="focus-ring mt-0.5 size-4 shrink-0 rounded accent-primary"
                      />
                      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium text-foreground">
                          {item.name}
                        </span>
                        {item.description ? (
                          <span className="mt-0.5 line-clamp-2 break-words text-xs text-muted-foreground">
                            {item.description}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {hasDetails ? (
          <DetailsSection leftOut={review.leftOut} findings={detailFindings} taken={review.taken} />
        ) : null}

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </PaneScrollBody>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-paper pt-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] pr-[calc(1rem+env(safe-area-inset-right))] @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-medium text-muted-foreground">
            <Trans>Import to</Trans>
          </span>
          <SegmentedTabs<AgentsLevel>
            label={t`Import destination`}
            value={level}
            onChange={onLevelChange}
            options={[
              {
                value: "project",
                label: t`This Space`,
                disabled: importing || changingPlugin || !projectId || !canEditSpace,
              },
              {
                value: "user",
                label: t`All my Spaces`,
                disabled: importing || changingPlugin,
              },
            ]}
          />
        </div>

        <Button type="button" disabled={disableImport} onClick={onImport}>
          {importing ? (
            <>
              <Loader2 aria-hidden className="size-4 animate-spin" />
              <Trans>Importing…</Trans>
            </>
          ) : (
            <Trans>Import</Trans>
          )}
        </Button>
      </div>
    </div>
  );
}

function DetailsSection({
  leftOut,
  findings,
  taken,
}: {
  leftOut: InspectSuccess["leftOut"];
  findings: readonly AgentFinding[];
  taken: InspectSuccess["taken"];
}) {
  const { errors, missingDependencies, warnings } = groupedFindings(findings);
  return (
    <details className="rounded-lg border border-border-subtle px-3.5 py-2 text-xs">
      <summary className="focus-ring cursor-pointer rounded-sm font-medium text-muted-foreground hover:text-foreground">
        <Trans>Details</Trans>
      </summary>
      <div className="mt-2.5 flex flex-col gap-3">
        {taken.length > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="font-medium text-foreground">
              <Trans>Already in another package</Trans>
            </p>
            <ul className="space-y-0.5 pl-4 text-muted-foreground">
              {taken.map((item) => (
                <li key={`${item.kind}:${item.name}`} className="list-disc break-words">
                  {item.kind === "agent" ? t`Agent "${item.name}"` : t`Skill "${item.name}"`}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {errors.size > 0 || missingDependencies.length > 0 || warnings.size > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="font-medium text-foreground">
              <Trans>Import notes</Trans>
            </p>
            {errors.size > 0 ? (
              <ul className="space-y-1">
                {[...errors].map(([file, own]) => (
                  <li key={file} className="break-words">
                    <span className="font-medium text-foreground">{file}</span>
                    <span className="block text-destructive">
                      <Trans>Won't load</Trans>
                    </span>
                    <SentenceList items={own.map(findingSentence)} className="px-0 pr-0 pl-4" />
                  </li>
                ))}
              </ul>
            ) : null}
            {missingDependencies.length > 0 ? (
              <ul className="space-y-1 text-foreground">
                {missingDependencies.map((finding, index) => (
                  <li key={`${finding.code}-${index}`} className="break-words">
                    {findingSentence(finding)}
                  </li>
                ))}
              </ul>
            ) : null}
            {warnings.size > 0 ? (
              <ul className="space-y-1 text-foreground">
                {[...warnings].map(([sentence, fileSet]) => {
                  const files = [...fileSet];
                  return (
                    <li key={sentence} className="break-words">
                      {files.length === 1 ? (
                        <>
                          <span className="font-medium">{files[0]}</span>
                          <SentenceList items={[sentence]} className="px-0 pr-0 pl-4" />
                        </>
                      ) : (
                        <details>
                          <summary className="focus-ring cursor-pointer break-words rounded-sm">
                            {sentence}{" "}
                            <span className="text-muted-foreground">
                              {plural(files.length, { one: "In # file", other: "In # files" })}
                            </span>
                          </summary>
                          <ul className="space-y-0.5 py-1 pl-4 text-muted-foreground">
                            {files.map((file) => (
                              <li key={file} className="break-words">
                                {file}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        ) : null}

        {leftOut.length > 0 ? (
          <div className="flex flex-col gap-1">
            <p className="font-medium text-foreground">
              <Trans>Left out</Trans>
            </p>
            <ul className="space-y-1 pl-4 text-muted-foreground">
              {leftOut.map((entry) => (
                <li key={`${entry.path}:${entry.reason}`} className="list-disc break-words">
                  <span className="text-foreground">{entry.path}</span>{" "}
                  <span>({leftOutReason(entry.reason)})</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </details>
  );
}
