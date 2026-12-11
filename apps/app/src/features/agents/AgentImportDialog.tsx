import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFinding,
  type AgentsLevel,
  type SaveOutcome,
  shownFindings,
} from "@meridian/contracts/agents";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, BookOpen, Bot, Loader2 } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { useAccountId } from "@/client/account/account-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { PhoneSheet } from "@/components/ui/phone-shell";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { useOpenAgentFile } from "./agent-file-document";
import {
  type AgentImportPhase,
  backToImportPaste,
  cancelImportInspect,
  closeAgentImport,
  firstImportedFile,
  type ImportReview,
  type InspectSuccess,
  inspectImportUrl,
  leftOutReason,
  runAgentImport,
  setImportLevel,
  setImportUrl,
  toggleImportItem,
  useAgentImportState,
} from "./agent-import-store";
import { SentenceList } from "./FindingsChip";
import { findingSentence, groupedFindings } from "./findings";
import { packageLabel } from "./package-save";
import { SaveResult, saveResultHeading } from "./SaveResult";

export function AgentImportDialogHost({ projectId }: { projectId: string }) {
  const state = useAgentImportState(projectId);
  const useSheet = usePhoneSheet();
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  const openFile = useOpenAgentFile(projectId);

  if (!state.open) return null;

  const close = () => closeAgentImport(projectId);
  const { phase } = state;

  const title =
    phase.kind === "result"
      ? t`Imported ${phase.title}`
      : phase.kind === "review"
        ? phase.review.title
        : t`Import Agents and skills`;

  const description =
    phase.kind === "result"
      ? t`Import result`
      : phase.kind === "review"
        ? t`Choose what to import and where it goes`
        : t`Paste a GitHub repository address to inspect its Agents and skills`;

  const canGoBack = phase.kind === "review" && !phase.busy;

  const body =
    phase.kind === "paste" || phase.kind === "inspecting" ? (
      <PasteStep
        url={phase.url}
        error={phase.kind === "paste" ? phase.error : null}
        inspecting={phase.kind === "inspecting"}
        onUrlChange={(value) => setImportUrl(projectId, value)}
        onSubmit={(value) => void inspectImportUrl(projectId, value)}
        onCancel={() => cancelImportInspect(projectId)}
      />
    ) : phase.kind === "review" ? (
      <ReviewStep
        phase={phase}
        projectId={projectId}
        onSelectPlugin={(plugin) => void inspectImportUrl(projectId, phase.url, { plugin })}
        onToggleItem={(sourcePath) => toggleImportItem(projectId, sourcePath)}
        onLevelChange={(level) => setImportLevel(projectId, level)}
        onImport={() => void runAgentImport(projectId, queryClient, accountId)}
      />
    ) : phase.kind === "result" ? (
      <ResultStep
        phase={phase}
        projectId={projectId}
        onOpenFile={(level, path) => {
          close();
          openFile(level, path);
        }}
        onClose={close}
      />
    ) : null;

  if (useSheet) {
    return (
      <PhoneSheet
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={
          <span className="flex min-w-0 items-center gap-1.5">
            {canGoBack ? (
              <IconButton
                size="sm"
                label={t`Change address`}
                onClick={() => backToImportPaste(projectId)}
              >
                <ArrowLeft aria-hidden />
              </IconButton>
            ) : null}
            <span className="truncate">{title}</span>
          </span>
        }
        description={description}
        closeLabel={t`Close`}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-4 pt-2">{body}</div>
      </PhoneSheet>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="flex max-h-[85svh] w-[calc(100vw-1rem)] max-w-lg flex-col gap-4 p-5 outline-none sm:w-full sm:p-6">
        <DialogHeader className="pr-8 text-left">
          <div className="flex items-center gap-1.5">
            {canGoBack ? (
              <IconButton
                size="sm"
                label={t`Change address`}
                onClick={() => backToImportPaste(projectId)}
              >
                <ArrowLeft aria-hidden />
              </IconButton>
            ) : null}
            <DialogTitle className="min-w-0 truncate">{title}</DialogTitle>
          </div>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}

const WRITING_PACK_URL = "https://github.com/haowjy/creative-writing-skills";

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
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!inspecting && url.trim()) onSubmit(url);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-sm font-medium text-foreground">
          <Trans>GitHub URL</Trans>
        </label>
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
        {error ? (
          <p id={errorId} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        disabled={inspecting}
        onClick={() => {
          onUrlChange(WRITING_PACK_URL);
          onSubmit(WRITING_PACK_URL);
        }}
        className="focus-ring flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded-lg border border-border-subtle px-3 py-2 text-left text-sm transition-colors hover:bg-ink-fill disabled:pointer-events-none disabled:opacity-50"
      >
        <span className="flex min-w-0 items-center gap-2 font-medium text-foreground">
          <BookOpen aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <Trans>The writing pack</Trans>
        </span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          haowjy/creative-writing-skills
        </span>
      </button>
      <DialogFooter>
        {inspecting ? (
          <Button type="button" variant="ghost" onClick={onCancel}>
            <Trans>Cancel</Trans>
          </Button>
        ) : null}
        <Button type="submit" disabled={inspecting || !url.trim()}>
          {inspecting ? (
            <>
              <Loader2 aria-hidden className="size-4 animate-spin" />
              <Trans>Checking…</Trans>
            </>
          ) : (
            <Trans>Continue</Trans>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ReviewStep({
  phase,
  projectId,
  onSelectPlugin,
  onToggleItem,
  onLevelChange,
  onImport,
}: {
  phase: ImportReview;
  projectId: string;
  onSelectPlugin: (plugin: string) => void;
  onToggleItem: (sourcePath: string) => void;
  onLevelChange: (level: AgentsLevel) => void;
  onImport: () => void;
}) {
  const pluginLabelId = useId();
  const { review, selected, busy } = phase;
  const inspecting = busy?.kind === "inspect" ? busy : undefined;
  const importing = busy?.kind === "import";
  const changingCollection = inspecting !== undefined && inspecting.plugin !== review.plugin;
  const level = inspecting?.level ?? phase.level;
  const error = busy ? null : phase.error;
  const visibleFindings = shownFindings(review.findings);
  const restrictionLost = visibleFindings.filter(
    (finding) => finding.code === "field.restriction-lost",
  );
  const detailFindings = visibleFindings.filter(
    (finding) => finding.code !== "field.restriction-lost",
  );
  const hasDetails =
    review.leftOut.length > 0 || detailFindings.length > 0 || review.taken.length > 0;
  const disableImport = Boolean(busy) || (review.items.length > 0 && selected.size === 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <DialogBody className="flex min-h-0 flex-1 flex-col gap-3">
        {review.plugins.length > 1 ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={pluginLabelId} className="text-xs font-medium text-muted-foreground">
              <Trans>Collection</Trans>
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

        {restrictionLost.length > 0 ? (
          <div
            role="alert"
            className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning-tint px-3 py-2 text-xs text-warning-ink"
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
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              <Trans>Also brings</Trans>
            </span>
            <ul className="flex flex-wrap gap-1.5">
              {review.dependencies.map((dependency) => (
                <li
                  key={dependency.name}
                  className="rounded-md border border-border-subtle px-2 py-0.5 text-xs text-foreground"
                >
                  {dependency.title || dependency.name}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {review.items.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">
            <Trans>Flow found no Agents or skills it can read here.</Trans>
          </p>
        ) : (
          <div className={cn("flex flex-col gap-1", inspecting && "opacity-60")}>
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
                    <label className="flex min-h-10 cursor-pointer items-start gap-2.5 px-3 py-2 transition-colors hover:bg-ink-fill coarse:min-h-11">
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
      </DialogBody>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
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
              label: t`This project`,
              disabled: importing || changingCollection || !projectId,
            },
            { value: "user", label: t`All my projects`, disabled: importing || changingCollection },
          ]}
        />
      </div>

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <DialogFooter className="shrink-0">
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
      </DialogFooter>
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
    <details className="rounded-lg border border-border-subtle px-3 py-2 text-xs">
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
              <Trans>What Save will report</Trans>
            </p>
            {errors.size > 0 ? (
              <ul className="space-y-1">
                {[...errors].map(([file, own]) => (
                  <li key={file} className="break-words">
                    <span className="font-medium text-foreground">{file}</span>
                    <span className="block text-destructive">
                      <Trans>Won't save</Trans>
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

function isTextOnlyImport(outcome: SaveOutcome): boolean {
  if (outcome.outcome === "saved") return false;
  const errors = outcome.findings.filter((item) => item.severity === "error");
  return (
    errors.some((item) => item.code === "flow.manifest-missing") &&
    errors.every(
      (item) => item.code === "flow.manifest-missing" || item.code === "flow.manifest-required",
    )
  );
}

function TextOnlyImportResult({
  outcome,
  projectId,
  onOpenFile,
  onClose,
}: {
  outcome: SaveOutcome;
  projectId: string;
  onOpenFile: (level: AgentsLevel, path: string) => void;
  onClose: () => void;
}) {
  const files = outcome.findings
    .filter((item) => item.code === "flow.manifest-required" && item.file !== "import.toml")
    .map((item) => item.file);
  const nonErrorOutcome: SaveOutcome = {
    ...outcome,
    findings: outcome.findings.filter((item) => item.severity !== "error"),
  };
  const list = (
    <ul className="px-2 py-1 text-xs text-foreground">
      {files.map((file) => {
        const path = `${outcome.folder}${file}`;
        return (
          <li key={file} className="wrap-anywhere">
            {projectId ? (
              <button
                type="button"
                className="focus-ring block max-w-full break-words rounded-sm text-left text-foreground underline underline-offset-2 hover:bg-ink-fill"
                onClick={() => onOpenFile(outcome.level, path)}
              >
                {path}
              </button>
            ) : (
              path
            )}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className="flex flex-col gap-1">
      <p className="px-2 py-1 text-xs text-muted-foreground">
        <Trans>No Agents or skills to save yet. These files are in the folder as text.</Trans>
      </p>
      {files.length > 8 ? (
        <details className="px-2 py-1 text-xs text-foreground">
          <summary className="focus-ring cursor-pointer rounded-sm">
            {plural(files.length, { one: "# file imported", other: "# files imported" })}
          </summary>
          {list}
        </details>
      ) : files.length > 0 ? (
        list
      ) : null}
      {nonErrorOutcome.findings.length > 0 || nonErrorOutcome.renamed.length > 0 ? (
        <SaveResult outcome={nonErrorOutcome} projectId={projectId || null} onOpen={onClose} />
      ) : null}
    </div>
  );
}

function ResultStep({
  phase,
  projectId,
  onOpenFile,
  onClose,
}: {
  phase: Extract<AgentImportPhase, { kind: "result" }>;
  projectId: string;
  onOpenFile: (level: AgentsLevel, path: string) => void;
  onClose: () => void;
}) {
  const firstFile = firstImportedFile(phase.packages);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <DialogBody className="flex min-h-0 flex-1 flex-col gap-3">
        {phase.packages.map((pkg) => {
          const textOnly = isTextOnlyImport(pkg.outcome);
          const empty =
            pkg.outcome.outcome === "unchanged" &&
            pkg.outcome.findings.length === 0 &&
            pkg.outcome.renamed.length === 0;
          return (
            <div key={`${pkg.level}:${pkg.folder}`} className="flex flex-col gap-1">
              <p className="text-xs font-medium text-muted-foreground">
                {textOnly
                  ? t`Imported as text in ${packageLabel(pkg.outcome)}`
                  : saveResultHeading(pkg.outcome)}
              </p>
              {textOnly ? (
                <TextOnlyImportResult
                  outcome={pkg.outcome}
                  projectId={projectId}
                  onOpenFile={onOpenFile}
                  onClose={onClose}
                />
              ) : empty ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  <Trans>Already up to date.</Trans>
                </p>
              ) : (
                <SaveResult outcome={pkg.outcome} projectId={projectId || null} onOpen={onClose} />
              )}
            </div>
          );
        })}
      </DialogBody>
      <DialogFooter className="shrink-0">
        <Button type="button" variant="ghost" onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
        {firstFile && projectId ? (
          <Button type="button" onClick={() => onOpenFile(firstFile.level, firstFile.path)}>
            <Trans>Open</Trans>
          </Button>
        ) : null}
      </DialogFooter>
    </div>
  );
}
