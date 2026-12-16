import { t } from "@lingui/core/macro";
import {
  type AgentsLevel,
  type ImportCommandRequest,
  type ImportPackageResponse,
  type InspectImportRequest,
  type InspectImportResponse,
  importPackageResponseSchema,
} from "@meridian/contracts/agents";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { inspectAgentImport, undoAgentImport } from "@/client/api/agents-api";
import { type AgentCommand, useAgentCommandRecords } from "@/client/query/agent-commands";
import { invalidateAgentReads } from "@/client/query/agent-files-cache";
import type { PackageRef } from "./package-reference";
import { ImportUploadError } from "./package-upload";

export type InspectSuccess = Extract<InspectImportResponse, { ok: true }>;
export type ImportedPackage = Extract<ImportPackageResponse, { ok: true }>["packages"][number];

export type AgentsManagerSelection =
  | { kind: "import" }
  | { kind: "pending"; id: string }
  | { kind: "package"; pkg: PackageRef }
  | { kind: "builtin" };

type UndoState =
  | { kind: "ready" | "pending" | "failed" | "later-save"; id: string }
  | { kind: "undone"; keptEdits: boolean };

export type RecentImportReceipt = {
  accountId: string;
  title: string;
  packages: readonly ImportedPackage[];
  undo: UndoState | null;
};

export type ImportSource = { url: string } | { upload: string; archive: Promise<Blob> };

export type AgentImportPhase =
  | { kind: "paste"; url: string; error: string | null }
  | { kind: "inspecting"; url: string; source: ImportSource }
  | {
      kind: "review";
      url: string;
      source: ImportSource;
      review: InspectSuccess;
      selected: ReadonlySet<string>;
      level: AgentsLevel;
      error: string | null;
      checking?: boolean;
    };

export type ImportReview = Extract<AgentImportPhase, { kind: "review" }>;

export type AgentsManagerState = {
  open: boolean;
  selection: AgentsManagerSelection | null;
  defaultLevel: AgentsLevel;
  phase: AgentImportPhase;
  recentImport: RecentImportReceipt | null;
  shownImportId?: string;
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
  if (a.kind === "pending" && b.kind === "pending") return a.id === b.id;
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
    case "bad-archive":
      return t`Couldn't read the ZIP file.`;
    case "upload-changed":
      return t`The upload no longer matches the reviewed file.`;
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
      return t`This package is too large to import.`;
    case "entries":
      return t`This package has too many files to import.`;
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

export function openAgentsManager(
  projectId: string,
  selection?: Extract<AgentsManagerSelection, { kind: "builtin" | "package" }>,
) {
  const current = read(projectId);
  write(projectId, { ...current, open: true, selection: selection ?? current.selection });
}

export function selectAgentsManagerItem(
  projectId: string,
  selection: AgentsManagerSelection,
  defaultLevel?: AgentsLevel,
) {
  const current = read(projectId);
  if (current.selection && sameManagerSelection(current.selection, selection)) return;
  write(projectId, { ...current, selection, defaultLevel: defaultLevel ?? current.defaultLevel });
}

export function dismissRecentImport(projectId: string) {
  const current = read(projectId);
  if (current.recentImport) write(projectId, { ...current, recentImport: null });
}

export function openAgentImport(
  projectId: string,
  defaultLevel: AgentsLevel = "project",
  url?: string,
) {
  abortInspect(projectId);
  write(projectId, {
    ...read(projectId),
    open: true,
    selection: { kind: "import" },
    defaultLevel,
    phase: { kind: "paste", url: url ?? "", error: null },
  });
  if (url) void inspectImportSource(projectId, { url });
}

export function closeAgentsManager(projectId: string) {
  abortInspect(projectId);
  write(projectId, { ...read(projectId), open: false, phase: INITIAL_PASTE });
}

export function setImportUrl(projectId: string, url: string) {
  abortInspect(projectId);
  write(projectId, { ...read(projectId), phase: { kind: "paste", url, error: null } });
}

export async function inspectImportSource(
  projectId: string,
  source: ImportSource,
  options: { plugin?: string; level?: AgentsLevel; canEditSpace?: boolean } = {},
) {
  const url = "url" in source ? normalizeImportUrl(source.url) : "";
  if ("url" in source && !url) return;
  const current = read(projectId);
  const previous =
    current.phase.kind === "review" && source === current.phase.source ? current.phase : undefined;
  const level = resolveImportLevel(
    options.level ?? previous?.level ?? current.defaultLevel,
    projectId,
    options.canEditSpace ?? true,
  );
  const plugin = options.plugin ?? previous?.review.plugin ?? null;
  const fields = {
    level,
    ...(projectId ? { projectId } : {}),
    ...(plugin ? { hint: { plugin } } : {}),
  };
  const request: InspectImportRequest =
    "upload" in source
      ? {
          ...fields,
          upload: source.upload,
          ...(previous && {
            pin: { commit: previous.review.pin.commit, ref: null, path: "" as const },
          }),
        }
      : { ...fields, url, ...(previous && { pin: previous.review.pin }) };
  abortInspect(projectId);
  const controller = new AbortController();
  inspectControllers.set(projectId, controller);
  write(projectId, {
    ...current,
    phase: previous
      ? { ...previous, checking: true, error: null }
      : { kind: "inspecting", url, source },
  });

  const failed = (error: string): AgentImportPhase =>
    previous ? { ...previous, checking: false, error } : { kind: "paste", url, error };
  let phase: AgentImportPhase;
  try {
    const archive = "archive" in source ? await source.archive : undefined;
    controller.signal.throwIfAborted();
    const response = await inspectAgentImport(request, controller.signal, archive);
    phase = response.ok
      ? {
          kind: "review",
          url,
          source,
          review: response,
          selected: new Set(
            response.items
              .filter(
                ({ sourcePath }) =>
                  !previous ||
                  previous.review.plugin !== response.plugin ||
                  previous.selected.has(sourcePath),
              )
              .map(({ sourcePath }) => sourcePath),
          ),
          level,
          error: null,
        }
      : failed(importFetchErrorMessage(response.error.code));
  } catch (error) {
    phase = failed(
      error instanceof ImportUploadError
        ? error.message
        : "upload" in source
          ? t`Couldn't check the upload.`
          : t`Couldn't reach GitHub right now.`,
    );
  }
  if (inspectControllers.get(projectId) !== controller) return;
  inspectControllers.delete(projectId);
  write(projectId, { ...read(projectId), phase });
}

export function cancelImportInspect(projectId: string) {
  const current = read(projectId);
  const { phase } = current;
  abortInspect(projectId);
  if (phase.kind === "inspecting")
    write(projectId, { ...current, phase: { kind: "paste", url: phase.url, error: null } });
  else if (phase.kind === "review" && phase.checking)
    write(projectId, { ...current, phase: { ...phase, checking: false } });
}

export function toggleImportItem(projectId: string, sourcePath: string) {
  const current = read(projectId);
  if (current.phase.kind !== "review" || current.phase.checking) return;
  const next = new Set(current.phase.selected);
  if (next.has(sourcePath)) next.delete(sourcePath);
  else next.add(sourcePath);
  write(projectId, { ...current, phase: { ...current.phase, selected: next } });
}

export async function runAgentImport(
  projectId: string,
  submit: (
    ref: PackageRef,
    request: Omit<ImportCommandRequest, "level" | "projectId">,
    title: string,
  ) => Promise<{ id: string } | undefined> | undefined,
) {
  const current = read(projectId);
  if (current.phase.kind !== "review" || current.phase.checking) return;
  const { source, url, review, selected, level } = current.phase;
  if (review.items.length && !selected.size) return;
  const pin = review.pin;
  const request = {
    ...(selected.size !== review.items.length ? { selection: [...selected] } : {}),
    ...(review.plugin ? { hint: { plugin: review.plugin } } : {}),
  };
  const record = await submit(
    { level, folder: review.folder },
    "upload" in source
      ? { ...request, source: { kind: "upload", digest: pin.commit }, uploadName: source.upload }
      : { ...request, source: { kind: "github", url, pin } },
    review.title,
  );
  const latest = read(projectId);
  if (record && latest.phase === current.phase)
    write(projectId, {
      ...latest,
      selection: { kind: "pending", id: record.id },
      phase: INITIAL_PASTE,
    });
}

export function useAgentImportJobs(projectId: string, selected: AgentsManagerSelection | null) {
  const commands = useAgentCommandRecords(projectId);
  const accountId = useAccountId();
  const id = selected?.kind === "pending" ? selected.id : undefined;
  const completed = commands.findLast(
    (record) =>
      record.kind === "agent_import" &&
      record.body.projectId === projectId &&
      (id === undefined || record.id === id) &&
      record.state === "done" &&
      record.observed,
  );
  useEffect(() => {
    if (!completed) return;
    const latest = read(projectId);
    if (latest.shownImportId === completed.id) return;
    const result = importPackageResponseSchema.parse(completed.outcome?.result);
    const first = result.ok ? result.packages[0] : undefined;
    const selected = latest.selection?.kind === "pending" && latest.selection.id === completed.id;
    if (!first || !result.ok) {
      if (selected) write(projectId, { ...latest, selection: { kind: "import" } });
      return;
    }
    write(projectId, {
      ...latest,
      selection:
        selected || latest.selection === null
          ? { kind: "package", pkg: { level: first.level, folder: first.folder } }
          : latest.selection,
      shownImportId: completed.id,
      recentImport: {
        accountId,
        title: completed.body.title ?? "",
        packages: result.packages,
        undo: result.undo ? { kind: "ready", id: result.undo } : null,
      },
    });
  }, [completed, accountId, projectId]);
  return commands.filter(
    (r): r is AgentCommand<"agent_import"> =>
      r.kind === "agent_import" && (r.state !== "done" || !r.observed || r.id === id),
  );
}

export async function undoRecentImport(
  projectId: string,
  queryClient: QueryClient,
  accountId: string,
) {
  const current = read(projectId);
  const receipt = current.recentImport;
  const state = receipt?.undo;
  if (
    !receipt ||
    receipt.accountId !== accountId ||
    (state?.kind !== "ready" && state?.kind !== "failed")
  )
    return;
  const { id } = state;
  const { level } = receipt.packages[0];
  const update = (undo: UndoState) => {
    const latest = read(projectId);
    if (
      latest.recentImport?.undo &&
      "id" in latest.recentImport.undo &&
      latest.recentImport.undo.id === id
    )
      write(projectId, { ...latest, recentImport: { ...latest.recentImport, undo } });
  };
  update({ kind: "pending", id });
  try {
    const result = await undoAgentImport({
      level,
      undo: id,
      ...(level === "project" && { projectId }),
    });
    if (!result.ok) {
      update({ kind: result.error.code === "later-save" ? "later-save" : "failed", id });
      return;
    }
    update({ kind: "undone", keptEdits: result.keptEdits });
    await invalidateAgentReads(queryClient, projectId, accountId);
  } catch {
    update({ kind: "failed", id });
  }
}

export function useAgentsManagerState(projectId: string): AgentsManagerState {
  return useSyncExternalStore(
    subscribe,
    () => read(projectId),
    () => DEFAULT_STATE,
  );
}
