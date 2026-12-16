import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFileChange,
  type AgentFileStatus,
  type AgentFinding,
  type AgentPackageStatus,
  type AgentsLevel,
  agentsRootOf,
  shownFindings,
} from "@meridian/contracts/agents";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Bot,
  ChevronRight,
  ExternalLink,
  Feather,
  FileText,
  FolderOpen,
  GitBranch,
  Loader2,
  MoreHorizontal,
  Package,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useAccountId, useDocumentSessionRegistry } from "@/client/account/account-context";
import { listSelectionAvailableSkills } from "@/client/api/threads-api";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { availableSkillsKey } from "@/client/query/useAvailableSkills";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { PhoneTakeover } from "@/components/ui/phone-shell";
import { role } from "@/components/ui/roles";
import { SectionLabel } from "@/components/ui/section-label";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { useEntryActions } from "@/features/project/context/entry-drag/entry-actions";
import { revealFolderInSidebar } from "@/features/project/context/tree-reveal";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { isRemovedImport } from "./agent-entry-actions";
import { makeLevelFile, useAgentFileDocument, useOpenAgentFile } from "./agent-file-document";
import { writeFirstText } from "./agent-file-template";
import {
  type AgentImportPhase,
  type AgentsManagerSelection,
  backToImportPaste,
  cancelImportInspect,
  closeAgentsManager,
  dismissRecentImport,
  firstImportedFile,
  type ImportReview,
  type InspectSuccess,
  inspectImportUrl,
  leftOutReason,
  openAgentImport,
  type RecentImportReceipt,
  runAgentImport,
  selectAgentsManagerItem,
  setImportLevel,
  setImportUrl,
  toggleImportItem,
  useAgentImportState,
} from "./agent-import-store";
import { scopeLabelOf } from "./agents-flat-list";
import { BuiltinAgentFileDialog } from "./BuiltinAgentFileDialog";
import { SentenceList } from "./FindingsChip";
import { findingSentence, groupedFindings } from "./findings";
import {
  type PackageRef,
  packageFolderOf,
  packageImportOf,
  packageLabel,
  packageTitleOf,
  statusOf,
  usePackageSaves,
} from "./package-save";
import { usePackageUpdates } from "./package-update";
import { ErrorGroups, FileLink, FileList, NoteGroups } from "./ResultLists";
import { SavedDiffDialog } from "./SavedDiffDialog";
import { SaveResult, saveResultHeading } from "./SaveResult";
import { useTakeUpstreamFile } from "./take-upstream-file";
import { UpdateResult } from "./UpdateResult";

const AGENTS_SCHEMES = ["space", "home"] as const;
const WRITING_PACK_URL = "https://github.com/haowjy/creative-writing-skills";

type DiffTarget = {
  pkg: PackageRef;
  change: AgentFileChange;
  compareWith: "saved" | "upstream";
};

function packageKey(pkg: PackageRef): string {
  return `${pkg.level}|${pkg.folder}`;
}

function sameSelection(a: AgentsManagerSelection, b: AgentsManagerSelection): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "package" && b.kind === "package") {
    return a.pkg.level === b.pkg.level && a.pkg.folder === b.pkg.folder;
  }
  return true;
}

function compactSourceLabel(url: string): string {
  const match = url.match(/^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/.*)?$/i);
  return match?.[1] ?? url;
}

function railPackageTitle(pkg: PackageRef, status?: AgentPackageStatus): string {
  if (!pkg.folder) return t`Custom`;
  return packageTitleOf(pkg, status);
}

function countSummary(agentCount: number, skillCount: number): string {
  const parts: string[] = [];
  if (agentCount > 0) {
    parts.push(plural(agentCount, { one: "# Agent", other: "# Agents" }));
  }
  if (skillCount > 0) {
    parts.push(plural(skillCount, { one: "# skill", other: "# skills" }));
  }
  if (parts.length === 0) return t`No items`;
  return parts.join(", ");
}

function hasMcpOrHooksLeftOut(leftOut: InspectSuccess["leftOut"]): boolean {
  return leftOut.some(
    (entry) => entry.reason === "mcp-not-run" || entry.reason === "hooks-not-run",
  );
}

export function AgentsManagerDialogHost({ projectId }: { projectId: string }) {
  const state = useAgentImportState(projectId);
  if (!state.open) return null;
  return <AgentsManagerDialog projectId={projectId} />;
}

function AgentsManagerDialog({ projectId }: { projectId: string }) {
  const state = useAgentImportState(projectId);
  const isPhone = usePhoneShell();
  const files = useAgentFiles(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const projectTree = trees.space.tree;
  const userTree = trees.home.tree;
  const catalog = useAgentCatalog(true, projectId);
  const skillsQuery = useQuery({
    queryKey: [...availableSkillsKey, "project", projectId || null],
    queryFn: async ({ signal }) =>
      (await listSelectionAvailableSkills({ projectId: projectId || null }, signal)).skills,
    staleTime: 5 * 60_000,
    enabled: Boolean(projectId),
  });
  const registry = useDocumentSessionRegistry();
  const entryActions = useEntryActions(projectId);
  const openFile = useOpenAgentFile(projectId);
  const documentOf = useAgentFileDocument(projectId);
  const [builtinFile, setBuiltinFile] = useState<AgentFileStatus | null>(null);
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);

  const visiblePackages = useMemo(() => {
    const raw = files?.packages ?? [];
    return raw.filter((pkg) => {
      if (!isRemovedImport(pkg)) return true;
      const tree = pkg.level === "project" ? projectTree : userTree;
      const folder = tree?.findFolder(`/${agentsRootOf(pkg.level).path}/${pkg.folder}`);
      return (
        !folder || !tree?.descendants(folder.entryId).some((id) => tree.entry(id)?.kind === "file")
      );
    });
  }, [files, projectTree, userTree]);

  const projectPackages = useMemo(
    () => visiblePackages.filter((pkg) => pkg.level === "project"),
    [visiblePackages],
  );
  const userPackages = useMemo(
    () => visiblePackages.filter((pkg) => pkg.level === "user"),
    [visiblePackages],
  );

  const filesByPackageKey = useMemo(() => {
    const map = new Map<string, AgentFileStatus[]>();
    for (const file of files?.files ?? []) {
      if (file.level === "builtin") continue;
      const key = packageKey({ level: file.level, folder: packageFolderOf(file.path) });
      const list = map.get(key);
      if (list) list.push(file);
      else map.set(key, [file]);
    }
    return map;
  }, [files]);

  const builtinFiles = useMemo(
    () => (files?.files ?? []).filter((file) => file.level === "builtin"),
    [files],
  );

  const agentMetaByKey = useMemo(() => {
    const map = new Map<string, { name: string; description: string }>();
    for (const item of catalog.agents ?? []) {
      if (item.path) {
        map.set(`${item.level}:${item.path}`, { name: item.name, description: item.description });
      }
      map.set(`${item.level}:slug:${item.slug}`, {
        name: item.name,
        description: item.description,
      });
    }
    return map;
  }, [catalog.agents]);

  const skillMetaBySlug = useMemo(() => {
    const map = new Map<string, { name: string; description: string }>();
    for (const item of skillsQuery.data ?? []) {
      map.set(item.slug, { name: item.name, description: item.description });
    }
    return map;
  }, [skillsQuery.data]);

  const activeSelection: AgentsManagerSelection = useMemo(() => {
    if (state.selection) return state.selection;
    const first = projectPackages[0] ?? userPackages[0];
    if (first) {
      return { kind: "package", pkg: { level: first.level, folder: first.folder } };
    }
    return { kind: "builtin" };
  }, [state.selection, projectPackages, userPackages]);

  const close = useCallback(() => closeAgentsManager(projectId), [projectId]);

  const select = useCallback(
    (next: AgentsManagerSelection) => {
      if (next.kind === "import") {
        if (activeSelection.kind !== "import") {
          selectAgentsManagerItem(projectId, next);
        }
        return;
      }
      selectAgentsManagerItem(projectId, next);
    },
    [activeSelection.kind, projectId],
  );

  const openFolderFor = useCallback(
    (pkg: PackageRef) => {
      const tree = pkg.level === "project" ? projectTree : userTree;
      if (!tree) return;
      const root = agentsRootOf(pkg.level);
      const rootPath = `/${root.path}`;
      const rel = pkg.folder.replace(/\/+$/, "");
      const fullPath = rel ? `${rootPath}/${rel}` : rootPath;
      const folder = tree.findFolder(fullPath);
      if (folder) {
        close();
        revealFolderInSidebar(folder.entryId, { inFiles: true });
      }
    },
    [projectTree, userTree, close],
  );

  const copyBuiltin = useCallback(
    (file: AgentFileStatus, text: string) => {
      setBuiltinFile(null);
      if (!canEditSpace || !projectTree) return;
      const at =
        file.kind === "agent"
          ? { folders: ["agents"], leaf: `${file.slug}.md` }
          : { folders: ["skills", file.slug], leaf: "SKILL.md" };
      const rootPath = `/${agentsRootOf("project").path}`;
      const existing = projectTree.findPath([rootPath, ...at.folders, at.leaf].join("/"));
      if (existing?.kind === "file") {
        close();
        openFile("project", existing.path.slice(rootPath.length + 1));
        return;
      }
      const made = makeLevelFile(entryActions.project, projectTree, rootPath, at);
      void writeFirstText(registry, projectId, made.node, text);
      close();
    },
    [canEditSpace, projectTree, close, openFile, entryActions.project, registry, projectId],
  );

  const activePackageStatus =
    activeSelection.kind === "package" ? statusOf(visiblePackages, activeSelection.pkg) : undefined;

  const activePackageImport =
    activeSelection.kind === "package" ? packageImportOf(activePackageStatus) : null;

  const rightPane =
    activeSelection.kind === "import" ? (
      <ImportPane
        projectId={projectId}
        canEditSpace={canEditSpace}
        phase={state.phase}
        onClose={close}
        onOpenFile={(level, path) => {
          close();
          openFile(level, path);
        }}
      />
    ) : activeSelection.kind === "builtin" ? (
      <BuiltinOverviewPane
        files={builtinFiles}
        agentMetaByKey={agentMetaByKey}
        skillMetaBySlug={skillMetaBySlug}
        onOpenBuiltin={setBuiltinFile}
      />
    ) : (
      <PackageOverviewPane
        projectId={projectId}
        pkg={activeSelection.pkg}
        status={activePackageStatus}
        files={filesByPackageKey.get(packageKey(activeSelection.pkg)) ?? []}
        writable={activeSelection.pkg.level === "user" || canEditSpace}
        recentImport={
          state.recentImport?.packages.some(
            (p) => p.level === activeSelection.pkg.level && p.folder === activeSelection.pkg.folder,
          )
            ? state.recentImport
            : null
        }
        agentMetaByKey={agentMetaByKey}
        skillMetaBySlug={skillMetaBySlug}
        onDismissRecentImport={() => dismissRecentImport(projectId)}
        onOpenFile={(level, path) => {
          close();
          openFile(level, path);
        }}
        onOpenFolder={(() => {
          const tree = activeSelection.pkg.level === "project" ? projectTree : userTree;
          if (!tree) return undefined;
          const root = agentsRootOf(activeSelection.pkg.level);
          const rel = activeSelection.pkg.folder.replace(/\/+$/, "");
          const fullPath = rel ? `/${root.path}/${rel}` : `/${root.path}`;
          return tree.findFolder(fullPath) ? () => openFolderFor(activeSelection.pkg) : undefined;
        })()}
        onOpenDiff={setDiffTarget}
      />
    );

  const phoneItems: Array<{
    key: string;
    selection: AgentsManagerSelection;
    label: ReactNode;
    icon: typeof Plus;
  }> = [
    { key: "import", selection: { kind: "import" }, label: <Trans>Import</Trans>, icon: Plus },
    ...projectPackages.map((pkg) => ({
      key: packageKey(pkg),
      selection: {
        kind: "package" as const,
        pkg: { level: pkg.level, folder: pkg.folder },
      },
      label: railPackageTitle(pkg, pkg),
      icon: pkg.folder ? Package : FileText,
    })),
    ...userPackages.map((pkg) => ({
      key: packageKey(pkg),
      selection: {
        kind: "package" as const,
        pkg: { level: pkg.level, folder: pkg.folder },
      },
      label: railPackageTitle(pkg, pkg),
      icon: pkg.folder ? Package : FileText,
    })),
    { key: "builtin", selection: { kind: "builtin" }, label: <Trans>Flow</Trans>, icon: Feather },
  ];

  const diffStatus = diffTarget ? statusOf(visiblePackages, diffTarget.pkg) : undefined;
  const diffImportInfo = diffTarget ? packageImportOf(diffStatus) : activePackageImport;

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        {isPhone === null ? null : isPhone ? (
          <PhoneTakeover
            title={<Trans>Agents &amp; skills</Trans>}
            description={
              <Trans>Manage installed Agent and skill packages or import new ones.</Trans>
            }
            closeLabel={t`Close`}
            belowTitle={
              <nav
                className="flex items-center gap-1.5 overflow-x-auto pb-2.5"
                aria-label={t`Agent packages`}
                style={{
                  paddingLeft: "calc(0.75rem + env(safe-area-inset-left))",
                  paddingRight: "calc(0.75rem + env(safe-area-inset-right))",
                }}
              >
                {phoneItems.map((item) => {
                  const Icon = item.icon;
                  const active = sameSelection(activeSelection, item.selection);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => select(item.selection)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "focus-ring flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors active:scale-[0.98]",
                        active
                          ? "border-transparent bg-ink-fill-strong text-foreground"
                          : "border-border-subtle text-muted-foreground",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" aria-hidden />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
            }
          >
            <div
              className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pt-4"
              style={{
                paddingLeft: "calc(1rem + env(safe-area-inset-left))",
                paddingRight: "calc(1rem + env(safe-area-inset-right))",
                paddingBottom: "calc(1.25rem + env(safe-area-inset-bottom))",
              }}
            >
              {rightPane}
            </div>
          </PhoneTakeover>
        ) : (
          <DialogContent
            size="viewer"
            padding="none"
            className="@container/agents-manager flex h-[min(54rem,calc(100svh-3rem))] gap-0 overflow-hidden"
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col @[40rem]/agents-manager:flex-row">
              <aside className="flex shrink-0 flex-col gap-3 overflow-y-auto border-b border-border-subtle bg-ink-fill px-3 pt-4 pb-3 @[40rem]/agents-manager:w-60 @[40rem]/agents-manager:gap-4 @[40rem]/agents-manager:border-r @[40rem]/agents-manager:border-b-0 @[40rem]/agents-manager:py-5 @[52rem]/agents-manager:w-64">
                <DialogTitle className="px-2 pr-10 @[40rem]/agents-manager:pr-2">
                  <Trans>Agents &amp; skills</Trans>
                </DialogTitle>
                <DialogDescription className="sr-only">
                  <Trans>Manage installed Agent and skill packages or import new ones.</Trans>
                </DialogDescription>

                <button
                  type="button"
                  onClick={() => select({ kind: "import" })}
                  aria-current={activeSelection.kind === "import" ? "page" : undefined}
                  className={cn(
                    "focus-ring flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm font-medium transition-colors",
                    activeSelection.kind === "import"
                      ? "border-transparent bg-ink-fill-strong text-foreground"
                      : "border-border-subtle bg-paper text-foreground hover:bg-paper/80",
                  )}
                >
                  <Plus aria-hidden className="size-4 shrink-0" />
                  <span className="truncate">
                    <Trans>Import</Trans>
                  </span>
                </button>

                <nav className="flex flex-col gap-4" aria-label={t`Installed packages`}>
                  {projectPackages.length > 0 ? (
                    <RailGroup label={<Trans>This Space</Trans>}>
                      {projectPackages.map((pkg) => (
                        <RailPackageRow
                          key={packageKey(pkg)}
                          pkg={pkg}
                          files={filesByPackageKey.get(packageKey(pkg)) ?? []}
                          active={sameSelection(activeSelection, {
                            kind: "package",
                            pkg: { level: pkg.level, folder: pkg.folder },
                          })}
                          onSelect={() =>
                            select({
                              kind: "package",
                              pkg: { level: pkg.level, folder: pkg.folder },
                            })
                          }
                        />
                      ))}
                    </RailGroup>
                  ) : null}

                  {userPackages.length > 0 ? (
                    <RailGroup label={<Trans>All my Spaces</Trans>}>
                      {userPackages.map((pkg) => (
                        <RailPackageRow
                          key={packageKey(pkg)}
                          pkg={pkg}
                          files={filesByPackageKey.get(packageKey(pkg)) ?? []}
                          active={sameSelection(activeSelection, {
                            kind: "package",
                            pkg: { level: pkg.level, folder: pkg.folder },
                          })}
                          onSelect={() =>
                            select({
                              kind: "package",
                              pkg: { level: pkg.level, folder: pkg.folder },
                            })
                          }
                        />
                      ))}
                    </RailGroup>
                  ) : null}

                  <RailGroup label={<Trans>Built in</Trans>}>
                    <button
                      type="button"
                      onClick={() => select({ kind: "builtin" })}
                      aria-current={activeSelection.kind === "builtin" ? "page" : undefined}
                      className={cn(
                        "focus-ring flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
                        activeSelection.kind === "builtin"
                          ? "bg-ink-fill-strong text-foreground"
                          : "text-foreground hover:bg-ink-fill-strong/50",
                      )}
                    >
                      <Feather
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          <Trans>Flow</Trans>
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {builtinFiles.length === 1 && builtinFiles[0]?.slug === "general"
                            ? t`General`
                            : countSummary(
                                builtinFiles.filter((f) => f.kind === "agent").length,
                                builtinFiles.filter((f) => f.kind === "skill").length,
                              )}
                        </span>
                      </span>
                    </button>
                  </RailGroup>
                </nav>
              </aside>

              <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-paper">{rightPane}</div>
            </div>
          </DialogContent>
        )}
      </Dialog>

      <BuiltinAgentFileDialog
        file={builtinFile}
        onClose={() => setBuiltinFile(null)}
        onEditCopy={canEditSpace && projectTree ? copyBuiltin : undefined}
      />

      {diffTarget ? (
        <SavedDiffDialog
          projectId={projectId}
          pkg={diffTarget.pkg}
          saveId={diffStatus?.saveId ?? null}
          change={diffTarget.change}
          documentId={documentOf(diffTarget.pkg.level, diffTarget.change.path)}
          compareWith={diffTarget.compareWith}
          upstreamCommit={diffImportInfo?.commit ?? null}
          onClose={() => setDiffTarget(null)}
        />
      ) : null}
    </>
  );
}

function RailGroup({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <SectionLabel className="px-2">{label}</SectionLabel>
      <div className="flex flex-col gap-0.5">{children}</div>
    </div>
  );
}

function RailPackageRow({
  pkg,
  files,
  active,
  onSelect,
}: {
  pkg: AgentPackageStatus;
  files: readonly AgentFileStatus[];
  active: boolean;
  onSelect: () => void;
}) {
  const Icon = pkg.folder ? Package : FileText;
  const title = railPackageTitle(pkg, pkg);
  const agentCount = files.filter((f) => f.kind === "agent").length;
  const skillCount = files.filter((f) => f.kind === "skill").length;
  const hasErrors = pkg.findings.some((finding) => finding.severity === "error");
  const unsaved = pkg.state !== "saved";
  const subtitle = pkg.state === "removed" ? t`Removed` : countSummary(agentCount, skillCount);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "page" : undefined}
      className={cn(
        "focus-ring flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
        active
          ? "bg-ink-fill-strong text-foreground"
          : "text-foreground hover:bg-ink-fill-strong/50",
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
          {hasErrors ? (
            <>
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
              <span className="sr-only">
                <Trans>Has errors</Trans>
              </span>
            </>
          ) : unsaved ? (
            <>
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span className="sr-only">
                <Trans>Unsaved changes</Trans>
              </span>
            </>
          ) : null}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
      </span>
    </button>
  );
}

function BuiltinOverviewPane({
  files,
  agentMetaByKey,
  skillMetaBySlug,
  onOpenBuiltin,
}: {
  files: readonly AgentFileStatus[];
  agentMetaByKey: Map<string, { name: string; description: string }>;
  skillMetaBySlug: Map<string, { name: string; description: string }>;
  onOpenBuiltin: (file: AgentFileStatus) => void;
}) {
  const agents = files.filter((f) => f.kind === "agent");
  const skills = files.filter((f) => f.kind === "skill");

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-5 @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-7">
      <header className="mb-6 flex items-start justify-between gap-4 pr-8">
        <div className="min-w-0">
          <h2 className={role.sectionHeading}>
            <Trans>Flow</Trans>
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>
              <Trans>Built in</Trans>
            </span>
          </div>
        </div>
      </header>

      <div className="flex flex-col gap-6">
        <PackageItemsList
          agents={agents}
          skills={skills}
          agentMetaByKey={agentMetaByKey}
          skillMetaBySlug={skillMetaBySlug}
          onSelect={onOpenBuiltin}
        />
      </div>
    </div>
  );
}

function PackageOverviewPane({
  projectId,
  pkg,
  status,
  files,
  writable,
  recentImport,
  agentMetaByKey,
  skillMetaBySlug,
  onDismissRecentImport,
  onOpenFile,
  onOpenFolder,
  onOpenDiff,
}: {
  projectId: string;
  pkg: PackageRef;
  status: AgentPackageStatus | undefined;
  files: readonly AgentFileStatus[];
  writable: boolean;
  recentImport: RecentImportReceipt | null;
  agentMetaByKey: Map<string, { name: string; description: string }>;
  skillMetaBySlug: Map<string, { name: string; description: string }>;
  onDismissRecentImport: () => void;
  onOpenFile: (level: AgentsLevel, path: string) => void;
  onOpenFolder?: () => void;
  onOpenDiff: (target: DiffTarget) => void;
}) {
  const saves = usePackageSaves(projectId);
  const updates = usePackageUpdates(projectId);
  const takeUpstream = useTakeUpstreamFile(projectId);

  const title = recentImport?.title && !status ? recentImport.title : railPackageTitle(pkg, status);
  const scopeLabel = scopeLabelOf(pkg.level);
  const importInfo = packageImportOf(status);
  const hasUnreadableImport =
    status?.findings.some((finding) => finding.code === "flow.import-record-unreadable") ?? false;
  const hasDuplicateImport =
    status?.findings.some((finding) => finding.code === "flow.import-duplicate") ?? false;
  const canUpdate =
    writable &&
    status?.state !== "removed" &&
    !hasDuplicateImport &&
    (importInfo !== null || hasUnreadableImport);
  const updateState = updates.stateOf(pkg);
  const undoableUpdate =
    writable &&
    (updateState?.kind === "updated"
      ? true
      : updateState?.kind === "updating" ||
          updateState?.kind === "undoing" ||
          updateState?.kind === "undone"
        ? false
        : Boolean(importInfo?.undoable));

  const saveWord = saves.wordOf(pkg, status);
  const unsaved = Boolean(status && status.state !== "saved");
  const saving = saveWord?.kind === "saving";
  const undoSaveId = writable ? status?.undoable?.saveId : undefined;

  const deletedUpstream = importInfo?.deleted ?? [];
  const changes = status?.changes ?? [];
  const { errors, missingDependencies, warnings } = groupedFindings(status?.findings ?? []);
  const errorCount = [...errors.values()].reduce((count, own) => count + own.length, 0);
  const warningCount = warnings.size + missingDependencies.length;

  const agents = useMemo(() => files.filter((f) => f.kind === "agent"), [files]);
  const skills = useMemo(() => files.filter((f) => f.kind === "skill"), [files]);

  const hasOverflow = Boolean(onOpenFolder || undoableUpdate || undoSaveId);
  const versionText =
    importInfo?.version || (importInfo?.commit ? importInfo.commit.slice(0, 7) : null);

  const firstRecentFile = recentImport ? firstImportedFile(recentImport.packages) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-5 @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-7">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-3 pr-8">
        <div className="min-w-0 flex-1">
          <h2 className={cn(role.sectionHeading, "break-words")}>{title}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {importInfo?.url ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                <GitBranch aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{compactSourceLabel(importInfo.url)}</span>
              </span>
            ) : null}
            {versionText ? (
              <span className="font-mono" title={importInfo?.commit || undefined}>
                {versionText}
              </span>
            ) : null}
            <span>{scopeLabel}</span>
            {importInfo && !importInfo.chosen && importInfo.requiredBy.length > 0 ? (
              <span>{t`Required by ${importInfo.requiredBy.join(", ")}`}</span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {writable && status && (unsaved || saving) ? (
            <Button
              type="button"
              size="sm"
              disabled={saving}
              onClick={() => void saves.save([status])}
            >
              {saving ? (
                <>
                  <Loader2 aria-hidden className="size-3.5 animate-spin" />
                  <Trans>Saving…</Trans>
                </>
              ) : (
                <Trans>Save</Trans>
              )}
            </Button>
          ) : null}

          {canUpdate ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={updateState?.kind === "updating" || updateState?.kind === "undoing"}
              onClick={() => {
                if (hasUnreadableImport) {
                  onOpenFile(pkg.level, `${pkg.folder}import.toml`);
                  return;
                }
                void updates.update(pkg);
              }}
            >
              <RefreshCw
                aria-hidden
                className={cn("size-3.5", updateState?.kind === "updating" && "animate-spin")}
              />
              {updateState?.kind === "updating" ? <Trans>Updating…</Trans> : <Trans>Update</Trans>}
            </Button>
          ) : null}

          {hasOverflow ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton size="sm" label={t`More package actions`}>
                  <MoreHorizontal aria-hidden />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {onOpenFolder ? (
                  <DropdownMenuItem onSelect={onOpenFolder}>
                    <FolderOpen aria-hidden />
                    <Trans>Open folder</Trans>
                  </DropdownMenuItem>
                ) : null}
                {undoableUpdate ? (
                  <DropdownMenuItem onSelect={() => void updates.undo(pkg)}>
                    <RotateCcw aria-hidden />
                    <Trans>Undo update</Trans>
                  </DropdownMenuItem>
                ) : null}
                {undoSaveId ? (
                  <DropdownMenuItem onSelect={() => void saves.undo(pkg, undoSaveId)}>
                    <RotateCcw aria-hidden />
                    <Trans>Undo save</Trans>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>

      <div className="flex flex-col gap-5">
        {recentImport ? (
          <div className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-ink-fill/50 px-3.5 py-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <p className="font-medium text-foreground">
                <Trans>Imported {recentImport.title}</Trans>
              </p>
              <div className="flex items-center gap-1">
                {firstRecentFile && projectId ? (
                  <Button
                    type="button"
                    variant="quiet"
                    size="xs"
                    onClick={() => onOpenFile(firstRecentFile.level, firstRecentFile.path)}
                  >
                    <Trans>Open</Trans>
                  </Button>
                ) : null}
                <IconButton size="sm" label={t`Dismiss`} onClick={onDismissRecentImport}>
                  <X aria-hidden />
                </IconButton>
              </div>
            </div>
            {recentImport.packages.map((entry) => (
              <SaveResult
                key={`${entry.level}:${entry.folder}`}
                outcome={entry.outcome}
                projectId={projectId || null}
                onOpen={() => closeAgentsManager(projectId)}
              />
            ))}
          </div>
        ) : null}

        {saveWord?.kind === "unreached" && status ? (
          <InlineErrorRow
            message={t`Couldn't save changes.`}
            onRetry={() => void saves.save([status])}
          />
        ) : null}

        {saveWord?.kind === "undone" ? (
          <p role="status" className="text-xs text-muted-foreground">
            <Trans>Save undone.</Trans>
          </p>
        ) : null}

        {saveWord?.kind === "answered" &&
        (saveWord.outcome.findings.length > 0 || saveWord.outcome.renamed.length > 0) ? (
          <div className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-chrome p-2.5 text-xs">
            <p className="font-medium text-foreground">{saveResultHeading(saveWord.outcome)}</p>
            <SaveResult
              outcome={saveWord.outcome}
              projectId={projectId || null}
              onOpen={() => closeAgentsManager(projectId)}
            />
          </div>
        ) : null}

        {updateState ? (
          <UpdateResult
            pkg={pkg}
            state={updateState}
            undoable={undoableUpdate}
            onUndo={() => void updates.undo(pkg)}
            onDismiss={() => updates.dismiss(pkg)}
            onOpenFile={(levelPath) => onOpenFile(pkg.level, levelPath)}
            onCompareFile={(folder, levelPath) =>
              onOpenDiff({
                pkg: { level: pkg.level, folder },
                change: { path: levelPath, change: "changed" },
                compareWith: "upstream",
              })
            }
          />
        ) : null}

        {changes.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">
              <Trans>Pending changes</Trans>
            </h3>
            <ul className="flex max-h-48 flex-col overflow-y-auto rounded-lg border border-border-subtle bg-chrome p-1">
              {changes.map((change) => (
                <li key={change.path}>
                  <button
                    type="button"
                    className="focus-ring flex w-full min-w-0 items-baseline gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-ink-fill"
                    onClick={() => onOpenDiff({ pkg, change, compareWith: "saved" })}
                  >
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate font-mono text-foreground",
                        change.change === "deleted" && "text-muted-foreground line-through",
                      )}
                    >
                      {change.path}
                    </span>
                    <span
                      className={cn(
                        "shrink-0",
                        change.change === "added"
                          ? "text-jade-text"
                          : change.change === "deleted"
                            ? "text-destructive"
                            : "text-muted-foreground",
                      )}
                    >
                      {change.change === "added"
                        ? t`added`
                        : change.change === "deleted"
                          ? t`deleted`
                          : t`changed`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {deletedUpstream.length > 0 ? (
          <section className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">
              <Trans>Deleted from this import</Trans>
            </h3>
            <ul className="flex max-h-40 flex-col overflow-y-auto rounded-lg border border-border-subtle bg-chrome p-1">
              {deletedUpstream.map((file) => {
                const levelPath = `${pkg.folder}${file}`;
                const pending = takeUpstream.isPending(pkg.level, levelPath);
                return (
                  <li
                    key={file}
                    className="flex items-center justify-between gap-2 px-2 py-1 text-xs"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground line-through">
                      {file}
                    </span>
                    {writable ? (
                      <Button
                        type="button"
                        variant="quiet"
                        size="meta"
                        className="shrink-0"
                        disabled={pending}
                        onClick={() =>
                          void takeUpstream.take({ level: pkg.level, path: levelPath })
                        }
                      >
                        {pending ? <Trans>Restoring…</Trans> : <Trans>Take upstream's</Trans>}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {errorCount > 0 ? (
          <div className="flex flex-col gap-1.5 rounded-lg border border-destructive/30 bg-destructive-tint p-3 text-xs text-destructive">
            <p className="font-medium">
              {plural(errorCount, { one: "# error", other: "# errors" })}
            </p>
            <ErrorGroups
              errors={errors}
              label={(file) => file}
              open={(file) => onOpenFile(pkg.level, `${pkg.folder}${file}`)}
            />
          </div>
        ) : null}

        {warningCount > 0 ? (
          <CollapsiblePackageNotes
            key={`${pkg.level}|${pkg.folder}`}
            count={warningCount}
            missingDependencies={missingDependencies}
            warnings={warnings}
            onOpenFile={(file) => onOpenFile(pkg.level, `${pkg.folder}${file}`)}
            importDependency={
              writable ? (url) => openAgentImport(projectId, pkg.level, url) : undefined
            }
          />
        ) : null}

        {agents.length > 0 || skills.length > 0 ? (
          <PackageItemsList
            agents={agents}
            skills={skills}
            agentMetaByKey={agentMetaByKey}
            skillMetaBySlug={skillMetaBySlug}
            onSelect={(file) => {
              if (file.level !== "builtin") {
                onOpenFile(file.level, file.path);
              }
            }}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {status?.state === "removed" ? (
              <Trans>Removed. Save to stop using it.</Trans>
            ) : (
              <Trans>No Agents or skills in this package yet.</Trans>
            )}
          </p>
        )}
      </div>
    </div>
  );
}

function CollapsiblePackageNotes({
  count,
  missingDependencies,
  warnings,
  onOpenFile,
  importDependency,
}: {
  count: number;
  missingDependencies: AgentFinding[];
  warnings: Map<string, Set<string>>;
  onOpenFile: (file: string) => void;
  importDependency?: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-border-subtle bg-ink-fill/40 text-xs">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="focus-ring flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-left font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        <span>{plural(count, { one: "# note", other: "# notes" })}</span>
      </button>
      {open ? (
        <div className="border-t border-border-subtle px-3 py-2.5 text-warning-ink">
          <NoteGroups
            missingDependencies={missingDependencies}
            warnings={warnings}
            label={(file) => file}
            open={onOpenFile}
            importDependency={importDependency}
          />
        </div>
      ) : null}
    </div>
  );
}

function PackageItemsList({
  agents,
  skills,
  agentMetaByKey,
  skillMetaBySlug,
  onSelect,
}: {
  agents: readonly AgentFileStatus[];
  skills: readonly AgentFileStatus[];
  agentMetaByKey: Map<string, { name: string; description: string }>;
  skillMetaBySlug: Map<string, { name: string; description: string }>;
  onSelect: (file: AgentFileStatus) => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      {agents.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
            <span>
              <Trans>Agents</Trans>
            </span>
            <span className="tabular-nums">{agents.length}</span>
          </h3>
          <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
            {agents.map((item) => {
              const meta =
                agentMetaByKey.get(`${item.level}:${item.path}`) ??
                agentMetaByKey.get(`${item.level}:slug:${item.slug}`);
              const displayName = meta?.name || item.slug;
              const description = meta?.description || "";
              return (
                <PackageItemRow
                  key={`${item.level}:${item.path}`}
                  item={item}
                  displayName={displayName}
                  description={description}
                  onSelect={() => onSelect(item)}
                />
              );
            })}
          </ul>
        </section>
      ) : null}

      {skills.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-baseline gap-2 text-xs font-medium text-muted-foreground">
            <span>
              <Trans>Skills</Trans>
            </span>
            <span className="tabular-nums">{skills.length}</span>
          </h3>
          <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-paper">
            {skills.map((item) => {
              const meta = skillMetaBySlug.get(item.slug);
              const displayName = meta?.name || item.slug;
              const description = meta?.description || "";
              return (
                <PackageItemRow
                  key={`${item.level}:${item.path}`}
                  item={item}
                  displayName={displayName}
                  description={description}
                  onSelect={() => onSelect(item)}
                />
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function PackageItemRow({
  item,
  displayName,
  description,
  onSelect,
}: {
  item: AgentFileStatus;
  displayName: string;
  description: string;
  onSelect: () => void;
}) {
  const Icon = item.kind === "agent" ? Bot : BookOpen;
  const statusNote =
    item.unavailableReasons.length > 0
      ? t`Unavailable`
      : item.hiddenBy
        ? t`Replaced`
        : item.change
          ? t`Unsaved`
          : null;

  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        className="focus-ring flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-ink-fill"
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-medium text-foreground">{displayName}</span>
            {statusNote ? (
              <span
                className={cn(
                  "shrink-0 text-xs",
                  item.unavailableReasons.length > 0 ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {statusNote}
              </span>
            ) : null}
          </span>
          {description ? (
            <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{description}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function ImportPane({
  projectId,
  canEditSpace,
  phase,
  onClose,
  onOpenFile,
}: {
  projectId: string;
  canEditSpace: boolean;
  phase: AgentImportPhase;
  onClose: () => void;
  onOpenFile: (level: AgentsLevel, path: string) => void;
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
        onSubmit={(value) => void inspectImportUrl(projectId, value)}
        onCancel={() => cancelImportInspect(projectId)}
      />
    );
  }

  if (phase.kind === "review") {
    return (
      <ReviewStep
        phase={phase}
        projectId={projectId}
        canEditSpace={canEditSpace}
        onBack={() => backToImportPaste(projectId)}
        onSelectPlugin={(plugin) => void inspectImportUrl(projectId, phase.url, { plugin })}
        onToggleItem={(sourcePath) => toggleImportItem(projectId, sourcePath)}
        onLevelChange={(level) => setImportLevel(projectId, level)}
        onImport={() => void runAgentImport(projectId, queryClient, accountId)}
        onClose={onClose}
      />
    );
  }

  return (
    <ResultStep phase={phase} projectId={projectId} onOpenFile={onOpenFile} onClose={onClose} />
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
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-5 @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-7">
      <header className="mb-5 pr-8">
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
            haowjy/creative-writing-skills
          </span>
        </button>
      </form>
    </div>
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
  const showMcpNotice = hasMcpOrHooksLeftOut(review.leftOut);
  const hasDetails =
    review.leftOut.length > 0 || detailFindings.length > 0 || review.taken.length > 0;
  const disableImport = Boolean(busy) || (review.items.length > 0 && selected.size === 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-5 @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-7">
        <div className="flex flex-col gap-2 pr-8">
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
              {review.pin.ref ? <span>{review.pin.ref}</span> : null}
              <span className="font-mono">{review.pin.commit.slice(0, 7)}</span>
            </div>
          </div>
        </div>

        {review.plugins.length > 1 ? (
          <div className="flex max-w-sm flex-col gap-1.5">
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

        {showMcpNotice ? (
          <div className="flex items-start gap-2.5 rounded-lg border border-border-subtle bg-ink-fill/50 px-3.5 py-2.5 text-xs text-foreground">
            <Plug aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="leading-relaxed">
                <Trans>
                  This package lists MCP servers or hooks. Flow didn’t connect them or run its
                  hooks.
                </Trans>
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  settings.open("connections");
                }}
                className="focus-ring shrink-0 rounded-sm font-medium text-jade-text hover:underline"
              >
                <Trans>Settings → Connections</Trans>
              </button>
            </div>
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
                        href={dependency.url}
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
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-paper px-5 py-3.5 @[40rem]/agents-manager:px-9">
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
                disabled: importing || changingCollection || !projectId || !canEditSpace,
              },
              {
                value: "user",
                label: t`All my Spaces`,
                disabled: importing || changingCollection,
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
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-5 @[40rem]/agents-manager:px-9 @[40rem]/agents-manager:py-7">
        <header className="pr-8">
          <h2 className={role.sectionHeading}>
            <Trans>Imported {phase.title}</Trans>
          </h2>
        </header>

        {phase.packages.map((pkg) => {
          const textFiles = pkg.textFiles;
          const textOnly = Boolean(textFiles?.length);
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
              {textOnly && textFiles ? (
                <div className="flex flex-col gap-1">
                  <p className="px-2 py-1 text-xs text-muted-foreground">
                    <Trans>
                      No Agents or skills to save yet. These files are in the folder as text.
                    </Trans>
                  </p>
                  <FileList
                    className="px-2 py-1"
                    summary={plural(textFiles.length, {
                      one: "# file imported",
                      other: "# files imported",
                    })}
                  >
                    {textFiles.map((file) => {
                      const path = `${pkg.outcome.folder}${file}`;
                      return (
                        <li key={file} className="wrap-anywhere">
                          <FileLink
                            label={path}
                            onOpen={
                              projectId ? () => onOpenFile(pkg.outcome.level, path) : undefined
                            }
                            className="block break-words"
                          />
                        </li>
                      );
                    })}
                  </FileList>
                  <SaveResult
                    outcome={pkg.outcome}
                    projectId={projectId || null}
                    onOpen={onClose}
                  />
                </div>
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
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border-subtle px-5 py-3.5 @[40rem]/agents-manager:px-9">
        <Button type="button" variant="quiet" onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
        {firstFile && projectId ? (
          <Button type="button" onClick={() => onOpenFile(firstFile.level, firstFile.path)}>
            <Trans>Open</Trans>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
