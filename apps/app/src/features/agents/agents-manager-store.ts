import { t } from "@lingui/core/macro";
import type {
  AgentsLevel,
  ImportPackageResponse,
  InspectImportResponse,
} from "@meridian/contracts/agents";
import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { importAgentPackage, inspectAgentImport } from "@/client/api/agents-api";
import { invalidateAgentReads, runAgentWrite } from "@/client/query/useAgentFiles";
import type { PackageRef } from "./package-save";

export type InspectSuccess = Extract<InspectImportResponse, { ok: true }>;
export type ImportedPackage = Extract<ImportPackageResponse, { ok: true }>["packages"][number];

export type AgentsManagerSelection =
  | { kind: "import" }
  | { kind: "package"; pkg: PackageRef }
  | { kind: "builtin" };

export type RecentImportReceipt = {
  title: string;
  packages: readonly ImportedPackage[];
};

export type AgentImportPhase =
  | { kind: "paste"; url: string; error: string | null }
  | { kind: "inspecting"; url: string }
  | {
      kind: "review";
      url: string;
      review: InspectSuccess;
      selected: ReadonlySet<string>;
      level: AgentsLevel;
      error: string | null;
      busy?: { kind: "inspect"; level: AgentsLevel; plugin: string | null } | { kind: "import" };
    };

export type ImportReview = Extract<AgentImportPhase, { kind: "review" }>;

export type AgentsManagerState = {
  open: boolean;
  selection: AgentsManagerSelection | null;
  defaultLevel: AgentsLevel;
  phase: AgentImportPhase;
  recentImport: RecentImportReceipt | null;
};

const INITIAL_PASTE: AgentImportPhase = { kind: "paste", url: "", error: null };
const DEFAULT_STATE: AgentsManagerState = {
  open: false,
  selection: null,
  defaultLevel: "project",
  phase: INITIAL_PASTE,
  recentImport: null,
};

const states = new Map<string, AgentsManagerState>();
const inspectControllers = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function publish() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function read(projectId: string): AgentsManagerState {
  return states.get(projectId) ?? DEFAULT_STATE;
}

function write(projectId: string, next: AgentsManagerState) {
  states.set(projectId, next);
  publish();
}

function writeWithRead(
  projectId: string,
  build: (latest: AgentsManagerState) => AgentsManagerState,
) {
  return new Promise<void>((resolve) =>
    notifyManager.schedule(() => {
      write(projectId, build(read(projectId)));
      resolve();
    }),
  );
}

function abortInspect(projectId: string) {
  const controller = inspectControllers.get(projectId);
  if (!controller) return;
  inspectControllers.delete(projectId);
  controller.abort();
}

export function sameManagerSelection(
  a: AgentsManagerSelection,
  b: AgentsManagerSelection,
): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "package" && b.kind === "package") {
    return a.pkg.level === b.pkg.level && a.pkg.folder === b.pkg.folder;
  }
  return true;
}

export function compactSourceLabel(url: string): string {
  const match = url.match(/^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/.*)?$/i);
  return match?.[1] ?? url;
}

function resolveImportLevel(
  requested: AgentsLevel,
  projectId: string,
  canEditSpace: boolean,
): AgentsLevel {
  return projectId && canEditSpace ? requested : "user";
}

const REPO_SHORTHAND = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export function normalizeImportUrl(raw: string): string {
  const trimmed = raw.trim();
  if (REPO_SHORTHAND.test(trimmed)) return `https://github.com/${trimmed}`;
  if (trimmed.startsWith("github.com/")) return `https://${trimmed}`;
  return trimmed;
}

export function importFetchErrorMessage(code: string): string {
  switch (code) {
    case "not-found":
      return t`GitHub has no repository at that address.`;
    case "ref-not-found":
      return t`That branch or version wasn't found in the repository.`;
    case "path-not-found":
      return t`That folder wasn't found in the repository.`;
    case "path-refused":
      return t`That address points outside the repository.`;
    case "bad-url":
      return t`Enter a GitHub repository address, like https://github.com/owner/repo.`;
    case "host-refused":
      return t`Only public GitHub repositories (https://github.com/…) can be imported.`;
    case "rate-limited":
      return t`GitHub's rate limit is full right now. Try again in a few minutes.`;
    case "download":
    case "expanded":
      return t`This repository is too large to import.`;
    case "entries":
      return t`This repository has too many files to import.`;
    case "wall-time":
      return t`Reading this repository took too long. Try again.`;
    default:
      return t`Couldn't reach GitHub right now. Try again.`;
  }
}

export function leftOutReason(reason: string): string {
  switch (reason) {
    case "command-not-run":
      return t`Commands aren't run in Flow`;
    case "hooks-not-run":
      return t`Hooks aren't run in Flow`;
    case "mcp-not-run":
      return t`MCP servers aren't imported`;
    case "non-text":
      return t`Not a text file`;
    case "too-large":
      return t`Over 2 MB`;
    case "link":
      return t`Symbolic link`;
    case "unstable-path":
      return t`Path name isn't supported`;
    case "plugin-not-in-tree":
      return t`Not in this repository`;
    default:
      return reason;
  }
}

export function firstImportedFile(
  packages: readonly ImportedPackage[],
): { level: AgentsLevel; path: string } | null {
  const candidates: { level: AgentsLevel; path: string }[] = [];
  for (const pkg of packages) {
    for (const entry of pkg.outcome.changes) {
      if (entry.change !== "deleted") {
        candidates.push({ level: pkg.level, path: entry.path });
      }
    }
    if (pkg.outcome.changes.length === 0) {
      for (const file of pkg.textFiles ?? []) {
        candidates.push({ level: pkg.level, path: `${pkg.folder}${file}` });
      }
      for (const file of pkg.outcome.leftOut) {
        candidates.push({ level: pkg.level, path: `${pkg.folder}${file}` });
      }
    }
  }
  const skill = candidates.find(({ path }) => /(?:^|\/)SKILL\.md$/.test(path));
  if (skill) return skill;
  const agent = candidates.find(({ path }) => /(?:^|\/)agents\/[^/]+\.md$/.test(path));
  if (agent) return agent;
  const content = candidates.find(({ path }) => !/(?:^|\/)(?:import|mars)\.toml$/.test(path));
  return content ?? candidates[0] ?? null;
}

function isImporting(phase: AgentImportPhase) {
  return phase.kind === "review" && phase.busy?.kind === "import";
}

export function openAgentsManager(
  projectId: string,
  selection?: Exclude<AgentsManagerSelection, { kind: "import" }>,
) {
  const current = read(projectId);
  write(projectId, {
    ...current,
    open: true,
    selection: selection ?? null,
    recentImport: null,
  });
}

export function selectAgentsManagerItem(projectId: string, selection: AgentsManagerSelection) {
  const current = read(projectId);
  if (current.selection && sameManagerSelection(current.selection, selection)) return;
  write(projectId, {
    ...current,
    selection,
    recentImport: null,
  });
}

export function dismissRecentImport(projectId: string) {
  const current = read(projectId);
  if (!current.recentImport) return;
  write(projectId, { ...current, recentImport: null });
}

export function openAgentImport(
  projectId: string,
  defaultLevel: AgentsLevel = "project",
  url?: string,
) {
  const current = read(projectId);
  if (isImporting(current.phase)) {
    write(projectId, {
      ...current,
      open: true,
      selection: { kind: "import" },
      defaultLevel,
      recentImport: null,
    });
    return;
  }
  abortInspect(projectId);
  write(projectId, {
    open: true,
    selection: { kind: "import" },
    defaultLevel,
    phase: { kind: "paste", url: url ?? "", error: null },
    recentImport: null,
  });
  if (url) void inspectImportUrl(projectId, url);
}

export function closeAgentsManager(projectId: string) {
  const current = read(projectId);
  if (isImporting(current.phase)) {
    write(projectId, { ...current, open: false, recentImport: null });
    return;
  }
  abortInspect(projectId);
  write(projectId, {
    ...current,
    open: false,
    selection: null,
    phase: INITIAL_PASTE,
    recentImport: null,
  });
}

export function setImportUrl(projectId: string, url: string) {
  const current = read(projectId);
  if (current.phase.kind !== "paste") return;
  write(projectId, { ...current, phase: { kind: "paste", url, error: null } });
}

export async function inspectImportUrl(
  projectId: string,
  rawUrl: string,
  options: { plugin?: string; level?: AgentsLevel; canEditSpace?: boolean } = {},
) {
  const url = normalizeImportUrl(rawUrl);
  if (!url) return;
  const current = read(projectId);
  const review = current.phase.kind === "review" ? current.phase : undefined;
  if (review?.busy?.kind === "import") return;
  const canEditSpace = options.canEditSpace ?? true;
  const level = resolveImportLevel(
    options.level ?? review?.level ?? current.defaultLevel,
    projectId,
    canEditSpace,
  );
  const plugin = options.plugin ?? review?.review.plugin ?? null;
  abortInspect(projectId);
  const controller = new AbortController();
  inspectControllers.set(projectId, controller);
  write(projectId, {
    ...current,
    phase: review
      ? { ...review, busy: { kind: "inspect", level, plugin } }
      : { kind: "inspecting", url },
  });

  let phase: AgentImportPhase;
  function failed(error: string): AgentImportPhase {
    return review ? { ...review, busy: undefined, error } : { kind: "paste", url: rawUrl, error };
  }

  try {
    const response = await inspectAgentImport(
      {
        url,
        level,
        ...(projectId ? { projectId } : {}),
        ...(plugin ? { hint: { plugin } } : {}),
        ...(review ? { pin: review.review.pin } : {}),
      },
      controller.signal,
    );
    phase = response.ok
      ? {
          kind: "review",
          url,
          review: response,
          selected: new Set(
            response.items
              .filter(
                ({ sourcePath }) =>
                  !review ||
                  review.review.plugin !== response.plugin ||
                  review.selected.has(sourcePath),
              )
              .map(({ sourcePath }) => sourcePath),
          ),
          level,
          error: null,
        }
      : failed(importFetchErrorMessage(response.error.code));
  } catch {
    phase = failed(t`Couldn't reach GitHub right now. Try again.`);
  }
  if (inspectControllers.get(projectId) !== controller) return;
  inspectControllers.delete(projectId);
  write(projectId, { ...read(projectId), phase });
}

export function cancelImportInspect(projectId: string) {
  const current = read(projectId);
  const { phase } = current;
  if (phase.kind === "inspecting") {
    abortInspect(projectId);
    write(projectId, { ...current, phase: { kind: "paste", url: phase.url, error: null } });
  } else if (phase.kind === "review" && phase.busy?.kind === "inspect") {
    abortInspect(projectId);
    write(projectId, { ...current, phase: { ...phase, busy: undefined } });
  }
}

export function backToImportPaste(projectId: string) {
  const current = read(projectId);
  if (current.phase.kind !== "review" || current.phase.busy) return;
  write(projectId, {
    ...current,
    phase: { kind: "paste", url: current.phase.url, error: null },
  });
}

export function toggleImportItem(projectId: string, sourcePath: string) {
  const current = read(projectId);
  if (current.phase.kind !== "review" || current.phase.busy) return;
  const next = new Set(current.phase.selected);
  if (next.has(sourcePath)) next.delete(sourcePath);
  else next.add(sourcePath);
  write(projectId, { ...current, phase: { ...current.phase, selected: next } });
}

export function setImportLevel(projectId: string, level: AgentsLevel, canEditSpace = true) {
  const current = read(projectId);
  const { phase } = current;
  if (phase.kind !== "review" || phase.busy?.kind === "import") return;
  const resolved = resolveImportLevel(level, projectId, canEditSpace);
  if (phase.busy?.kind === "inspect") {
    if (phase.busy.level === resolved || phase.busy.plugin !== phase.review.plugin) return;
    // Toggling back can reuse the review still on screen.
    if (phase.level === resolved) {
      cancelImportInspect(projectId);
      return;
    }
  } else if (phase.level === resolved) return;
  void inspectImportUrl(projectId, phase.url, { level: resolved, canEditSpace });
}

export async function runAgentImport(
  projectId: string,
  queryClient: QueryClient,
  accountId: string,
) {
  const current = read(projectId);
  if (current.phase.kind !== "review" || current.phase.busy) return;
  const reviewPhase = current.phase;
  const { url, review, selected, level } = reviewPhase;
  const allSelected = selected.size === review.items.length;
  const selection = review.items.length > 0 && !allSelected ? [...selected] : undefined;
  write(projectId, {
    ...current,
    phase: { ...reviewPhase, busy: { kind: "import" } },
  });

  await runAgentWrite(projectId, async () => {
    try {
      const response = await importAgentPackage({
        url,
        pin: review.pin,
        level,
        ...(level === "project" ? { projectId } : {}),
        ...(selection !== undefined ? { selection } : {}),
        ...(review.plugin ? { hint: { plugin: review.plugin } } : {}),
      });
      if (!response.ok) {
        const latest = read(projectId);
        write(projectId, {
          ...latest,
          phase: {
            ...reviewPhase,
            error:
              response.error.code === "level-changed"
                ? t`Agent files kept changing. Try the import again.`
                : importFetchErrorMessage(response.error.code),
          },
        });
        return;
      }
      await invalidateAgentReads(queryClient, projectId, accountId);
      const firstPkg = response.packages[0];
      await writeWithRead(projectId, (latest) =>
        firstPkg
          ? {
              ...latest,
              selection: {
                kind: "package",
                pkg: { level: firstPkg.level, folder: firstPkg.folder },
              },
              phase: INITIAL_PASTE,
              recentImport: {
                title: review.title,
                packages: response.packages,
              },
            }
          : {
              ...latest,
              phase: INITIAL_PASTE,
            },
      );
    } catch {
      const latest = read(projectId);
      write(projectId, {
        ...latest,
        phase: {
          ...reviewPhase,
          error: t`Couldn't finish the import. Try again.`,
        },
      });
      await invalidateAgentReads(queryClient, projectId, accountId);
    }
  });
}

export function useAgentsManagerState(projectId: string): AgentsManagerState {
  return useSyncExternalStore(
    subscribe,
    () => read(projectId),
    () => DEFAULT_STATE,
  );
}
