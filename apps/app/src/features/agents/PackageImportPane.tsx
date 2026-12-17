import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFinding,
  type AgentPackageStatus,
  type AgentsLevel,
  shownFindings,
} from "@meridian/contracts/agents";
import {
  ArrowLeft,
  BookOpen,
  Bot,
  ChevronDown,
  ChevronRight,
  FileArchive,
  FolderOpen,
  GitBranch,
  Loader2,
  Package,
} from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useAgentCommands } from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { linkChipAttributes } from "@/core/editor/links";
import { cn } from "@/lib/utils";
import { type AgentKind, AgentKindToggle } from "./AgentKindToggle";
import { scopeLabelOf } from "./agents-flat-list";
import {
  type AgentImportPhase,
  backToImportSource,
  cancelImportInspect,
  compactSourceLabel,
  type ImportReview,
  type ImportSource,
  type InspectSuccess,
  inspectImportSource,
  leftOutReason,
  runAgentImport,
  setImportLevel,
  setImportUrl,
  toggleImportItem,
} from "./agents-manager-store";
import { PaneScrollBody } from "./PackageOverviewPane";
import { importName } from "./package-reference";
import { droppedFolder, ImportUploadError, pickedFolder, zipUpload } from "./package-upload";

const WRITING_PACK_URL = "https://github.com/haowjy/creative-writing-skills";

function restrictionReason(finding: AgentFinding): { key: string; label: string } {
  const first = String(finding.path[0] ?? "");
  const second = String(finding.path[1] ?? "");
  if (
    first === "tools" &&
    (second === "bash" || second === "bash_task" || second.startsWith("bash("))
  ) {
    return {
      key: "restriction:bash",
      label: t`Meridian Flow does not currently support allowing only some shell commands`,
    };
  }
  if (
    first === "tools" &&
    (second === "mcp" || second.startsWith("mcp(") || second.startsWith("mcp_"))
  ) {
    return {
      key: "restriction:mcp",
      label: t`Meridian Flow does not currently support limits on connected services`,
    };
  }
  if (first === "tools") {
    return {
      key: "restriction:tools",
      label: t`Meridian Flow does not currently support these tool limits`,
    };
  }
  if (first === "disallowed-tools") {
    return {
      key: "restriction:disallowed-tools",
      label: t`Meridian Flow does not currently support disallowed-tools`,
    };
  }
  if (first === "permission") {
    return {
      key: "restriction:permission",
      label: t`Meridian Flow does not currently support permission settings`,
    };
  }
  if (
    first === "network" ||
    first === "network-deny" ||
    first === "network-allow" ||
    finding.path.includes("network")
  ) {
    return {
      key: "restriction:network",
      label: t`Meridian Flow does not currently support network limits`,
    };
  }
  if (first === "sandbox" || finding.path.includes("sandbox")) {
    return {
      key: "restriction:sandbox",
      label: t`Meridian Flow does not currently support sandbox settings`,
    };
  }
  if (first === "approval" || finding.path.includes("approval")) {
    return {
      key: "restriction:approval",
      label: t`Meridian Flow does not currently support approval settings`,
    };
  }
  return {
    key: "restriction:other",
    label: t`Meridian Flow does not currently support one of its limits`,
  };
}

export function PackageImportPane({
  projectId,
  canEditSpace,
  phase,
  isPhone,
}: {
  projectId: string;
  canEditSpace: boolean;
  phase: AgentImportPhase;
  isPhone: boolean;
}) {
  const commands = useAgentCommands(projectId, "manager");
  const files = useAgentFiles(projectId);
  const userPackages = (files?.packages ?? []).filter(
    (pkg) => pkg.level === "user" && pkg.state !== "removed" && pkg.folder !== "",
  );
  const folderPicker = useRef<HTMLInputElement>(null);
  const archivePicker = useRef<HTMLInputElement>(null);
  const urlId = useId();
  const headingId = useId();
  const pluginId = useId();
  const checking =
    phase.kind === "inspecting" || (phase.kind === "review" && Boolean(phase.checking));
  const error = phase.kind === "inspecting" ? null : phase.error;
  const separateCopyLabel = (level: AgentsLevel) =>
    level === "project"
      ? t`Put a separate copy in This Space`
      : t`Put a separate copy in All my Spaces`;
  const existingAt = (level: AgentsLevel) =>
    phase.kind === "review" && phase.review.existing.some((entry) => entry.level === level);
  const copyChoice = (level: AgentsLevel, other: AgentsLevel) =>
    !existingAt(level) && existingAt(other) ? separateCopyLabel(level) : scopeLabelOf(level);

  const check = (source: ImportSource, options?: { plugin?: string }) =>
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
      {phase.kind === "review" ? (
        <>
          <PaneScrollBody className="gap-5">
            <ImportReviewPage
              headingId={headingId}
              pluginId={pluginId}
              phase={phase}
              userPackages={userPackages}
              showBack={!isPhone}
              onBack={() => backToImportSource(projectId)}
              onCancel={() => cancelImportInspect(projectId)}
              onPlugin={(plugin) => check(phase.source, { plugin })}
              onToggle={(path) => toggleImportItem(projectId, path)}
            />
          </PaneScrollBody>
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
                      if (value === "project" || value === "user") setImportLevel(projectId, value);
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
                void runAgentImport(projectId, (ref, request, title, preview) =>
                  commands.submit("agent_import", ref, request, title, preview),
                )
              }
            >
              {existingAt(phase.level) ? <Trans>Update</Trans> : <Trans>Import</Trans>}
            </Button>
          </footer>
        </>
      ) : (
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
        </PaneScrollBody>
      )}
    </section>
  );
}

function ImportReviewPage({
  headingId,
  pluginId,
  phase,
  userPackages,
  showBack,
  onBack,
  onCancel,
  onPlugin,
  onToggle,
}: {
  headingId: string;
  pluginId: string;
  phase: ImportReview;
  userPackages: readonly AgentPackageStatus[];
  showBack: boolean;
  onBack: () => void;
  onCancel: () => void;
  onPlugin: (plugin: string) => void;
  onToggle: (path: string) => void;
}) {
  const { review, selected, source } = phase;
  const dependencies = review.levels[phase.level]?.dependencies ?? review.dependencies;
  const restrictions = shownFindings(review.findings).filter((finding) => finding.restrictionLost);
  const folderName =
    importName(review.levels[phase.level]?.folder ?? review.folder) || review.title;
  const agents = review.items.filter((item) => item.kind === "agent");
  const skills = review.items.filter((item) => item.kind === "skill");
  const [kind, setKind] = useState<AgentKind>("agent");
  const shownKind: AgentKind = agents.length === 0 ? "skill" : skills.length === 0 ? "agent" : kind;
  const shownItems = shownKind === "agent" ? agents : skills;
  const showSource = !("upload" in source) || source.upload !== review.title;

  return (
    <>
      <header className="flex items-start gap-2 @[40rem]/agents-manager:pr-8">
        {showBack ? (
          <IconButton
            size="sm"
            variant="ghost"
            label={t`Back to import`}
            className="-ml-1.5 -mt-0.5 shrink-0"
            onClick={onBack}
          >
            <ArrowLeft aria-hidden />
          </IconButton>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className={cn(role.sectionHeading, "wrap-anywhere")}>
            {review.title}
          </h2>
          {showSource || review.revision.version ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {showSource ? (
                "upload" in source ? (
                  <span className="wrap-anywhere">{source.upload}</span>
                ) : (
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <GitBranch aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">{compactSourceLabel(phase.url)}</span>
                  </span>
                )
              ) : null}
              {review.revision.version ? <span>{review.revision.version}</span> : null}
            </div>
          ) : null}
          {review.existing.map(({ level, version }) => (
            <p key={level} className="mt-1 text-xs text-muted-foreground">
              {version
                ? t`Already in ${scopeLabelOf(level)} (${version})`
                : t`Already in ${scopeLabelOf(level)}`}
            </p>
          ))}
          {phase.checking ? (
            <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <span role="status" className="inline-flex items-center gap-1.5">
                <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />{" "}
                <Trans>Checking…</Trans>
              </span>
              <Button variant="quiet" size="xs" onClick={onCancel}>
                <Trans>Cancel</Trans>
              </Button>
            </div>
          ) : null}
          {phase.error ? (
            <p role="alert" className="mt-2 text-xs text-destructive">
              {phase.error}
            </p>
          ) : null}
        </div>
      </header>

      {review.plugins.length > 1 ? (
        <div className="flex max-w-xs flex-col gap-1 text-xs">
          <label htmlFor={pluginId} className="font-medium text-muted-foreground">
            <Trans>Which set</Trans>
          </label>
          <Select value={review.plugin ?? ""} disabled={phase.checking} onValueChange={onPlugin}>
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

      {review.items.length > 0 ? (
        <div className="flex flex-col gap-3">
          {agents.length > 0 && skills.length > 0 ? (
            <AgentKindToggle
              value={kind}
              onChange={setKind}
              agentCount={selectedCountLabel(agents, selected)}
              skillCount={selectedCountLabel(skills, selected)}
              className="max-w-xs"
            />
          ) : null}
          {shownItems.length > 0 ? (
            <ReviewItemGroup
              label={shownKind === "agent" ? <Trans>Agents</Trans> : <Trans>Skills</Trans>}
              showLabel={!(agents.length > 0 && skills.length > 0)}
              items={shownItems}
              selected={selected}
              disabled={Boolean(phase.checking)}
              onToggle={onToggle}
            />
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t`No Agents or skills found. The files will be added as documents in ${folderName}.`}
        </p>
      )}

      {dependencies.length > 0 ? (
        <AlsoInstallsSection
          packageTitle={review.title}
          dependencies={dependencies}
          allSpacesPackages={phase.level === "project" ? userPackages : undefined}
        />
      ) : null}

      {review.leftOut.length > 0 || restrictions.length > 0 ? (
        <NotImportedSection
          key={`${review.title}:${review.revision.commit}`}
          leftOut={review.leftOut}
          restrictions={restrictions}
          items={review.items}
        />
      ) : null}
    </>
  );
}

const LEFT_OUT_PREVIEW_COUNT = 10;

function AgentLabel({ name }: { name: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm text-foreground">
      <Bot aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{name}</span>
    </span>
  );
}

function LeftOutFileChip({ path }: { path: string }) {
  return (
    <span
      title={path}
      {...linkChipAttributes({ state: "filled", icon: "file" })}
      className="mx-0 inline-block max-w-full truncate whitespace-nowrap align-middle text-foreground"
    >
      {path}
    </span>
  );
}

function NotImportedSection({
  leftOut,
  restrictions,
  items,
}: {
  leftOut: InspectSuccess["leftOut"];
  restrictions: readonly AgentFinding[];
  items: InspectSuccess["items"];
}) {
  // A limit that won't apply belongs to an Agent that is imported: name the Agent,
  // not its file, so the row doesn't read as if the file was left behind.
  const agentNames = new Map(items.map((item) => [item.sourcePath, item.name]));
  const labelOf = (path: string) => {
    const agent = agentNames.get(path);
    return agent ? <AgentLabel name={agent} /> : <LeftOutFileChip path={path} />;
  };
  const byReason = new Map<string, { label: string; paths: string[] }>();
  const add = (key: string, label: string, path: string) => {
    const group = byReason.get(key);
    if (group) {
      if (!group.paths.includes(path)) group.paths.push(path);
    } else {
      byReason.set(key, { label, paths: [path] });
    }
  };
  for (const finding of restrictions) {
    const { key, label } = restrictionReason(finding);
    add(key, label, finding.file);
  }
  const unowned: string[] = [];
  for (const entry of leftOut) {
    if (entry.reason === "unowned") unowned.push(entry.path);
    else add(entry.reason, leftOutReason(entry.reason), entry.path);
  }
  const groups = [...byReason.entries()];
  const totalCount = groups.reduce((sum, [, { paths }]) => sum + paths.length, 0);

  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
        <span>
          <Trans>Not imported</Trans>
        </span>
        {totalCount > 0 ? <span className="tabular-nums">{totalCount}</span> : null}
      </h3>
      <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
        {groups.map(([reason, { label, paths }]) => {
          if (paths.length === 1) {
            const [path] = paths;
            return (
              <li
                key={`${reason}:${path}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3.5 py-2 text-xs"
              >
                {labelOf(path)}
                <span className="text-muted-foreground">{label}</span>
              </li>
            );
          }
          return (
            <li key={reason} className="flex flex-col gap-1.5 px-3.5 py-2.5 text-xs">
              <div className="flex items-baseline gap-2 text-muted-foreground">
                <span>{label}</span>
                <span className="tabular-nums">{paths.length}</span>
              </div>
              <LeftOutPaths paths={paths} labelOf={labelOf} />
            </li>
          );
        })}
        {unowned.length > 0 ? <UnownedFilesRow paths={unowned} /> : null}
      </ul>
    </section>
  );
}

// Repo files outside every Agent and skill are skipped on purpose and can run to
// thousands, so they get one line with the list behind a click.
function UnownedFilesRow({ paths }: { paths: readonly string[] }) {
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      rowRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return (
    <li ref={rowRef} className="flex scroll-mb-6 flex-col gap-1.5 px-3.5 py-2 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="focus-ring -mx-1 flex cursor-pointer items-center gap-1.5 rounded-sm px-1 text-left text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span>
          {plural(paths.length, {
            one: "# other file in the repo isn't part of any Agent or skill",
            other: "# other files in the repo aren't part of any Agent or skill",
          })}
        </span>
      </button>
      {open ? (
        <LeftOutPaths paths={paths} labelOf={(path) => <LeftOutFileChip path={path} />} />
      ) : null}
    </li>
  );
}

function LeftOutPaths({
  paths,
  labelOf,
}: {
  paths: readonly string[];
  labelOf: (path: string) => ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? paths : paths.slice(0, LEFT_OUT_PREVIEW_COUNT);
  const remaining = paths.length - visible.length;
  return (
    <>
      <ul className="flex flex-col gap-1">
        {visible.map((path) => (
          <li key={path} className="flex min-w-0">
            {labelOf(path)}
          </li>
        ))}
      </ul>
      {remaining > 0 ? (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="focus-ring self-start rounded-sm text-xs text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline"
        >
          {plural(remaining, { other: "Show # more" })}
        </button>
      ) : null}
    </>
  );
}

function dependencyCountSummary(items: InspectSuccess["dependencies"][number]["items"]): string {
  const agents = items.filter((item) => item.kind === "agent").length;
  const skills = items.length - agents;
  const parts: string[] = [];
  if (agents > 0) parts.push(plural(agents, { one: "# Agent", other: "# Agents" }));
  if (skills > 0) parts.push(plural(skills, { one: "# skill", other: "# skills" }));
  return parts.join(", ");
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemver(raw: string) {
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])] as const,
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/** Compare All my Spaces version against incoming (-1 = older, 0 = same, 1 = newer). */
function compareVersions(existing: string, incoming: string): -1 | 0 | 1 | null {
  const a = parseSemver(existing);
  const b = parseSemver(incoming);
  if (!a || !b) return existing.trim() === incoming.trim() ? 0 : null;
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const ai = a.prerelease[i];
    const bi = b.prerelease[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) < Number(bi) ? -1 : 1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

function allSpacesDependencyNote(
  name: string,
  allSpacesVersion: string | null | undefined,
  incomingVersion: string | null | undefined,
): string {
  const comparison =
    allSpacesVersion && incomingVersion ? compareVersions(allSpacesVersion, incomingVersion) : null;
  if (comparison === -1) {
    return t`${name} is also in All my Spaces (older version). This Space will use its own copy.`;
  }
  if (comparison === 1) {
    return t`${name} is also in All my Spaces (newer version). This Space will use its own copy.`;
  }
  if (comparison === 0) {
    return t`${name} is also in All my Spaces (same version). This Space will use its own copy.`;
  }
  return t`${name} is also in All my Spaces. This Space will use its own copy.`;
}

function AlsoInstallsSection({
  packageTitle,
  dependencies,
  allSpacesPackages,
}: {
  packageTitle: string;
  dependencies: InspectSuccess["dependencies"];
  allSpacesPackages?: readonly AgentPackageStatus[];
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
        <span>
          <Trans>Also installs</Trans>
        </span>
        <span className="tabular-nums">{dependencies.length}</span>
      </h3>
      <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
        {dependencies.map((dependency) => {
          const depName = dependency.title || importName(dependency.folder);
          const allSpacesMatch = allSpacesPackages?.find(
            (pkg) =>
              pkg.folder === dependency.folder ||
              pkg.import?.title === depName ||
              importName(pkg.folder) === depName,
          );
          const allSpacesNote = allSpacesMatch
            ? allSpacesDependencyNote(depName, allSpacesMatch.import?.version, dependency.version)
            : null;
          return (
            <AlsoInstallsRow
              key={dependency.folder}
              packageTitle={packageTitle}
              dependency={dependency}
              allSpacesNote={allSpacesNote}
            />
          );
        })}
      </ul>
    </section>
  );
}

function AlsoInstallsRow({
  packageTitle,
  dependency,
  allSpacesNote,
}: {
  packageTitle: string;
  dependency: InspectSuccess["dependencies"][number];
  allSpacesNote: string | null;
}) {
  const [open, setOpen] = useState(false);
  const name = dependency.title || importName(dependency.folder);
  const summary = dependencyCountSummary(dependency.items);
  const orderedItems = dependency.items;
  const agents = dependency.items.filter((item) => item.kind === "agent");
  const skills = dependency.items.filter((item) => item.kind === "skill");
  const [kind, setKind] = useState<AgentKind>("agent");
  const shownKind: AgentKind = agents.length === 0 ? "skill" : skills.length === 0 ? "agent" : kind;
  const shownItems = shownKind === "agent" ? agents : skills;
  const headerContent = (
    <>
      {orderedItems.length > 0 ? (
        <ChevronRight
          aria-hidden
          className={cn(
            "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      ) : (
        <span className="size-4 shrink-0" aria-hidden />
      )}
      <Package aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="wrap-anywhere text-sm font-medium text-foreground">{name}</span>
          {summary ? (
            <span className="shrink-0 text-xs text-muted-foreground">{summary}</span>
          ) : null}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {t`Required by ${packageTitle}`}
        </span>
        {allSpacesNote ? (
          <span className="mt-1 block text-xs text-muted-foreground">{allSpacesNote}</span>
        ) : null}
      </span>
    </>
  );

  return (
    <li>
      {orderedItems.length > 0 ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="focus-ring flex min-h-9 w-full cursor-pointer items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-ink-fill coarse:min-h-11"
        >
          {headerContent}
        </button>
      ) : (
        <div className="flex min-h-9 items-start gap-2.5 px-3.5 py-2.5 coarse:min-h-11">
          {headerContent}
        </div>
      )}
      {open && orderedItems.length > 0 ? (
        <div className="-mt-0.5 flex flex-col gap-2 pr-3.5 pb-2.5 pl-[4.125rem]">
          {agents.length > 0 && skills.length > 0 ? (
            <AgentKindToggle
              value={kind}
              onChange={setKind}
              agentCount={agents.length}
              skillCount={skills.length}
              className="max-w-xs"
            />
          ) : null}
          <ul className="flex flex-col gap-2">
            {shownItems.map((item) => {
              const Icon = item.kind === "agent" ? Bot : BookOpen;
              return (
                <li key={`${item.kind}:${item.name}`} className="flex min-w-0 items-start gap-2">
                  <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block wrap-anywhere text-sm text-foreground">{item.name}</span>
                    {item.description ? (
                      <span className="mt-0.5 block wrap-anywhere text-xs text-muted-foreground">
                        {item.description}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

function selectedCountLabel(
  items: readonly InspectSuccess["items"][number][],
  selected: ReadonlySet<string>,
): string {
  const count = items.filter((item) => selected.has(item.sourcePath)).length;
  return count === items.length ? String(items.length) : t`${count} of ${items.length}`;
}

function ReviewItemGroup({
  label,
  showLabel,
  items,
  selected,
  disabled,
  onToggle,
}: {
  label: ReactNode;
  showLabel: boolean;
  items: readonly InspectSuccess["items"][number][];
  selected: ReadonlySet<string>;
  disabled: boolean;
  onToggle: (path: string) => void;
}) {
  return (
    <section className="flex flex-col gap-2">
      {showLabel ? (
        <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
          <span>{label}</span>
          <span className="tabular-nums">{selectedCountLabel(items, selected)}</span>
        </h3>
      ) : null}
      <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
        {items.map((item) => {
          const Icon = item.kind === "agent" ? Bot : BookOpen;
          const checked = selected.has(item.sourcePath);
          return (
            <li key={item.sourcePath}>
              <label className="flex min-h-9 cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-colors hover:bg-ink-fill coarse:min-h-11">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onToggle(item.sourcePath)}
                  className="focus-ring mt-0.5 size-4 shrink-0 rounded accent-primary"
                />
                <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block wrap-anywhere text-sm font-medium",
                      checked ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {item.name}
                  </span>
                  {item.description ? (
                    <span className="mt-0.5 block wrap-anywhere text-xs text-muted-foreground">
                      {item.description}
                    </span>
                  ) : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
