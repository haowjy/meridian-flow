import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type AgentFinding, type AgentsLevel, shownFindings } from "@meridian/contracts/agents";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  ChevronDown,
  FileArchive,
  FolderOpen,
  Loader2,
} from "lucide-react";
import { type DragEvent, useId, useRef } from "react";
import { useAgentCommands } from "@/client/query/agent-commands";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { scopeLabelOf } from "./agents-flat-list";
import {
  type AgentImportPhase,
  cancelImportInspect,
  compactSourceLabel,
  type ImportReview,
  type ImportSource,
  type InspectSuccess,
  inspectImportSource,
  leftOutReason,
  runAgentImport,
  setImportUrl,
  toggleImportItem,
} from "./agents-manager-store";
import { SentenceList } from "./FindingsChip";
import { findingSentence, groupedFindings } from "./findings";
import { ImportCapabilities } from "./ImportCapabilities";
import { PaneScrollBody } from "./PackageOverviewPane";
import { droppedFolder, ImportUploadError, pickedFolder, zipUpload } from "./package-upload";

const WRITING_PACK_URL = "https://github.com/haowjy/creative-writing-skills";

export function PackageImportPane({
  projectId,
  canEditSpace,
  phase,
}: {
  projectId: string;
  canEditSpace: boolean;
  phase: AgentImportPhase;
}) {
  const commands = useAgentCommands(projectId, "manager");
  const folderPicker = useRef<HTMLInputElement>(null);
  const archivePicker = useRef<HTMLInputElement>(null);
  const urlId = useId();
  const headingId = useId();
  const pluginId = useId();
  const checking = phase.kind === "inspecting" || (phase.kind === "review" && phase.checking);
  const error = phase.kind === "inspecting" ? null : phase.error;
  const separateCopyLabel = (level: AgentsLevel) =>
    level === "project"
      ? t`Put a separate copy in This Space`
      : t`Put a separate copy in All my Spaces`;
  const existingAt = (level: AgentsLevel) =>
    phase.kind === "review" && phase.review.existing.some((entry) => entry.level === level);
  const copyChoice = (level: AgentsLevel, other: AgentsLevel) =>
    !existingAt(level) && existingAt(other) ? separateCopyLabel(level) : scopeLabelOf(level);

  const check = (source: ImportSource, options?: { level?: AgentsLevel; plugin?: string }) =>
    void inspectImportSource(projectId, source, { ...options, canEditSpace });

  function checkZip(file: File) {
    check({
      upload: file.name,
      archive: Promise.resolve().then(() => zipUpload(file)),
    });
  }

  function drop(event: DragEvent<HTMLElement>) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    const item = event.dataTransfer.items[0];
    const entry = item?.webkitGetAsEntry();
    const file = item?.getAsFile() ?? event.dataTransfer.files[0];
    if (event.dataTransfer.items.length > 1) {
      check({
        upload: t`Local upload`,
        archive: Promise.reject(
          new ImportUploadError(t`Choose one folder or .zip file at a time.`),
        ),
      });
    } else if (entry?.isDirectory) {
      check({ upload: entry.name, archive: droppedFolder(entry as FileSystemDirectoryEntry) });
    } else if (file) checkZip(file);
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-h-0 flex-1 flex-col"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDrop={drop}
    >
      <PaneScrollBody className="gap-5">
        <h2 id={headingId} className={role.sectionHeading}>
          <Trans>Import Agents &amp; skills</Trans>
        </h2>
        <div className="flex max-w-xl flex-col gap-2.5">
          <form
            className="flex flex-col gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!checking && phase.url.trim()) check({ url: phase.url });
            }}
          >
            <label htmlFor={urlId} className="text-xs font-medium text-foreground">
              <Trans>GitHub URL</Trans>
            </label>
            <div className="flex items-center gap-2">
              <Input
                id={urlId}
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://github.com/owner/repo"
                value={phase.url}
                aria-invalid={error && phase.url ? true : undefined}
                className="min-w-0 flex-1"
                onChange={(event) => setImportUrl(projectId, event.target.value)}
                onPaste={(event) => {
                  const pasted = event.clipboardData.getData("text");
                  if (!pasted.trim()) return;
                  const target = event.currentTarget;
                  if (target.selectionStart !== 0 || target.selectionEnd !== target.value.length)
                    return;
                  event.preventDefault();
                  check({ url: pasted });
                }}
              />
              <Button type="submit" variant="outline" disabled={checking || !phase.url.trim()}>
                <Trans>Check</Trans>
              </Button>
            </div>
          </form>
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-border-subtle px-2.5 py-1.5">
            <span className="mr-auto text-xs text-muted-foreground">
              <Trans>Drop a folder or .zip</Trans>
            </span>
            <Button variant="quiet" size="xs" onClick={() => folderPicker.current?.click()}>
              <FolderOpen aria-hidden className="size-3.5" /> <Trans>Choose folder</Trans>
            </Button>
            <Button variant="quiet" size="xs" onClick={() => archivePicker.current?.click()}>
              <FileArchive aria-hidden className="size-3.5" /> <Trans>Choose .zip</Trans>
            </Button>
            <input
              ref={folderPicker}
              type="file"
              hidden
              webkitdirectory=""
              multiple
              aria-label={t`Package folder`}
              onChange={(event) => {
                const files = [...(event.currentTarget.files ?? [])];
                event.currentTarget.value = "";
                const first = files[0];
                if (first)
                  check({
                    upload: first.webkitRelativePath.split("/")[0],
                    archive: pickedFolder(files),
                  });
              }}
            />
            <input
              ref={archivePicker}
              type="file"
              accept=".zip"
              hidden
              aria-label={t`ZIP archive`}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) checkZip(file);
              }}
            />
          </div>
          <Button
            variant="quiet"
            size="xs"
            className="self-start text-muted-foreground"
            onClick={() => check({ url: WRITING_PACK_URL })}
          >
            <BookOpen aria-hidden className="size-3.5" /> <Trans>Creative writing skills</Trans>
          </Button>
          {checking ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span role="status" className="inline-flex items-center gap-1.5">
                <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />{" "}
                <Trans>Checking…</Trans>
              </span>
              <Button variant="quiet" size="xs" onClick={() => cancelImportInspect(projectId)}>
                <Trans>Cancel</Trans>
              </Button>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        {phase.kind === "review" ? (
          <Review
            phase={phase}
            pluginId={pluginId}
            onPlugin={(plugin) => check(phase.source, { plugin })}
            onToggle={(path) => toggleImportItem(projectId, path)}
          />
        ) : null}
      </PaneScrollBody>
      {phase.kind === "review" ? (
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-paper pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] pr-[calc(1rem+env(safe-area-inset-right))] @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>
              <Trans>Import to</Trans>
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild disabled={checking}>
                <Chip asChild interactive>
                  <button type="button" aria-label={t`Import to ${scopeLabelOf(phase.level)}`}>
                    {scopeLabelOf(phase.level)} <ChevronDown aria-hidden className="size-3.5" />
                  </button>
                </Chip>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={phase.level}
                  onValueChange={(value) => {
                    if (value === "project" || value === "user")
                      check(phase.source, { level: value });
                  }}
                >
                  <DropdownMenuRadioItem value="project" disabled={!projectId || !canEditSpace}>
                    {copyChoice("project", "user")}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="user">
                    {copyChoice("user", "project")}
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <Button
            disabled={checking || (phase.review.items.length > 0 && phase.selected.size === 0)}
            onClick={() =>
              void runAgentImport(projectId, (ref, request, title) =>
                commands.submit("agent_import", ref, request, title),
              )
            }
          >
            {existingAt(phase.level) ? <Trans>Update</Trans> : <Trans>Import</Trans>}
          </Button>
        </footer>
      ) : null}
    </section>
  );
}

function Review({
  phase,
  pluginId,
  onPlugin,
  onToggle,
}: {
  phase: ImportReview;
  pluginId: string;
  onPlugin: (plugin: string) => void;
  onToggle: (path: string) => void;
}) {
  const { review, selected, source } = phase;
  const findings = shownFindings(review.findings);
  const restrictions = findings.filter((finding) => finding.restrictionLost);
  const notes = findings.filter((finding) => !finding.restrictionLost);
  const chosen = review.items.filter((item) => selected.has(item.sourcePath));
  const agents = chosen.filter((item) => item.kind === "agent");
  const skills = chosen.length - agents.length;
  const uncheckedAgents = new Set(
    review.items
      .filter(({ kind, sourcePath }) => kind === "agent" && !selected.has(sourcePath))
      .map(({ name }) => name),
  );
  const counts = [
    plural(agents.length, { one: "# Agent", other: "# Agents" }),
    plural(skills, { one: "# skill", other: "# skills" }),
  ].join(", ");

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h3 className={cn(role.sectionHeading, "wrap-anywhere")}>{review.title}</h3>
        <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span className="wrap-anywhere">
            {"upload" in source ? source.upload : compactSourceLabel(phase.url)}
          </span>
          {review.revision.version ? <span>{review.revision.version}</span> : null}
        </p>
        {review.existing.map(({ level, version }) => (
          <p key={level} className="mt-1 text-xs text-muted-foreground">
            {version
              ? t`Already in ${scopeLabelOf(level)} (${version})`
              : t`Already in ${scopeLabelOf(level)}`}
          </p>
        ))}
      </div>
      {restrictions.length ? (
        <div
          role="alert"
          className="rounded-lg border border-warning/40 bg-warning-tint px-3 py-2 text-xs text-warning-ink"
        >
          <p className="flex items-center gap-1.5 font-medium">
            <AlertTriangle aria-hidden className="size-3.5 shrink-0" />{" "}
            <Trans>Restrictions not carried over</Trans>
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {restrictions.map((finding, index) => (
              <li key={`${finding.file}-${index}`} className="wrap-anywhere">
                {finding.file}: {findingSentence(finding)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {agents.length ? (
        <ImportCapabilities agents={agents} uncheckedAgents={uncheckedAgents} />
      ) : null}
      {review.items.length || review.plugins.length > 1 ? (
        <details className="rounded-lg border border-border-subtle px-3.5 py-2 text-xs">
          <summary className="focus-ring cursor-pointer rounded-sm font-medium text-foreground">
            <Trans>Choose…</Trans> <span className="ml-1 text-muted-foreground">{counts}</span>
          </summary>
          {review.plugins.length > 1 ? (
            <div className="my-2 flex max-w-xs flex-col gap-1">
              <label htmlFor={pluginId} className="text-muted-foreground">
                <Trans>Plugin</Trans>
              </label>
              <Select
                value={review.plugin ?? ""}
                disabled={phase.checking}
                onValueChange={onPlugin}
              >
                <SelectTrigger id={pluginId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {review.plugins.map(({ name }) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <ul className="mt-2 divide-y divide-border-subtle">
            {review.items.map((item) => {
              const Icon = item.kind === "agent" ? Bot : BookOpen;
              return (
                <li key={item.sourcePath}>
                  <label className="flex min-h-9 cursor-pointer items-start gap-2 rounded-sm px-1.5 py-2 hover:bg-ink-fill coarse:min-h-11">
                    <input
                      type="checkbox"
                      checked={selected.has(item.sourcePath)}
                      disabled={phase.checking}
                      onChange={() => onToggle(item.sourcePath)}
                      className="focus-ring mt-0.5 size-4 shrink-0 rounded accent-primary"
                    />
                    <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block wrap-anywhere text-sm font-medium text-foreground">
                        {item.name}
                      </span>
                      {item.description ? (
                        <span className="line-clamp-2 wrap-anywhere text-muted-foreground">
                          {item.description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </details>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Trans>No Agents or skills found. The files will import as text.</Trans>
        </p>
      )}
      {review.dependencies.length ||
      review.leftOut.length ||
      review.taken.length ||
      notes.length ? (
        <DetailsSection
          leftOut={review.leftOut}
          findings={notes}
          taken={review.taken}
          dependencies={review.dependencies}
        />
      ) : null}
    </div>
  );
}
function DetailsSection({
  leftOut,
  findings,
  taken,
  dependencies,
}: {
  leftOut: InspectSuccess["leftOut"];
  findings: readonly AgentFinding[];
  taken: InspectSuccess["taken"];
  dependencies: InspectSuccess["dependencies"];
}) {
  const { errors, missingDependencies, warnings } = groupedFindings(findings);
  return (
    <details className="rounded-lg border border-border-subtle px-3.5 py-2 text-xs">
      <summary className="focus-ring cursor-pointer rounded-sm font-medium text-muted-foreground hover:text-foreground">
        <Trans>Details</Trans>
      </summary>
      <div className="mt-2.5 flex flex-col gap-3">
        {dependencies.length > 0 ? (
          <p className="text-muted-foreground">{t`Also imports: ${dependencies.map(({ title, name }) => title || name).join(", ")}`}</p>
        ) : null}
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
