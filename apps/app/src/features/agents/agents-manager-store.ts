import { t } from "@lingui/core/macro";
import {
  type AgentsLevel,
  agentFilePath,
  type ImportCommandRequest,
  type ImportPackageResponse,
  type InspectImportRequest,
  type InspectImportResponse,
} from "@meridian/contracts/agents";
import { useSyncExternalStore } from "react";
import { inspectAgentImport } from "@/client/api/agents-api";
import type { ImportPreview } from "@/client/query/agent-commands";
import type { PackageRef } from "./package-reference";
import { ImportUploadError } from "./package-upload";

export type InspectSuccess = Extract<InspectImportResponse, { ok: true }>;
export type ImportedPackage = Extract<
  ImportPackageResponse,
  { status: "imported" }
>["packages"][number];

export type AgentsManagerSelection =
  | { kind: "import" }
  | { kind: "pending"; id: string }
  | { kind: "package"; pkg: PackageRef };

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
};

const INITIAL_PASTE: AgentImportPhase = { kind: "paste", url: "", error: null };
const DEFAULT_STATE: AgentsManagerState = {
  open: false,
  selection: null,
  defaultLevel: "project",
  phase: INITIAL_PASTE,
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
  const github = url.match(/^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?(?:\/.*)?$/i);
  if (github?.[1]) return github[1];
  const marketplace = url.match(/^https?:\/\/packages\.meridian-flow\.com\/([^/?#]+)\/?$/i);
  if (marketplace?.[1]) return marketplace[1];
  return url;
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
  if (/^(?:github\.com|packages\.meridian-flow\.com)\//i.test(trimmed)) return `https://${trimmed}`;
  if (REPO_SHORTHAND.test(trimmed)) return `https://github.com/${trimmed}`;
  return trimmed;
}

const NON_RETRYABLE_IMPORT_FETCH_ERRORS = new Set([
  "bad-archive",
  "upload-expired",
  "upload-changed",
  "not-found",
  "ref-not-found",
  "path-not-found",
  "path-refused",
  "bad-url",
  "host-refused",
  "plugin_not_found",
  "import_not_found",
  "import_unreadable",
  "download",
  "expanded",
  "entries",
]);

export function isRetryableImportFetchError(code?: string): boolean {
  return !code || !NON_RETRYABLE_IMPORT_FETCH_ERRORS.has(code);
}

export function importFetchErrorMessage(code: string): string {
  switch (code) {
    case "bad-archive":
      return t`Couldn't read the .zip file. Choose a valid .zip archive.`;
    case "upload-expired":
      return t`The .zip was cleared after 7 days. Choose it again.`;
    case "upload-changed":
      return t`This file changed since you chose it. Choose it again.`;
    case "not-found":
      return t`Package not found. Check the address, or make sure the repository is public.`;
    case "ref-not-found":
      return t`That branch or version wasn't found. Check the address and try again.`;
    case "path-not-found":
      return t`That folder wasn't found in the package. Check the address and try again.`;
    case "path-refused":
      return t`That address points outside the package. Check the address and try again.`;
    case "bad-url":
      return t`Enter a package address, like https://github.com/owner/repo.`;
    case "host-refused":
      return t`Only Meridian Flow package addresses and public GitHub repositories (https://github.com/…) can be imported.`;
    case "plugin_not_found":
      return t`This plugin is no longer in the repository.`;
    case "import_not_found":
      return t`This package is no longer installed.`;
    case "import_unreadable":
      return t`Couldn't read the package's import record.`;
    case "destination-changed":
      return t`Installed packages changed while updating. Try again.`;
    case "rate-limited":
      return t`GitHub is busy. Try again in a few minutes.`;
    case "download":
    case "expanded":
      return t`This package is too large to import. Remove large files and try again.`;
    case "entries":
      return t`This package has too many files to import. Try a smaller folder.`;
    case "wall-time":
      return t`Reading this package took too long. Try again.`;
    default:
      return t`Couldn't reach the package source right now. Try again.`;
  }
}

export function leftOutReason(reason: string): string {
  switch (reason) {
    case "command-not-run":
      return t`Meridian Flow does not currently support commands`;
    case "hooks-not-run":
      return t`Meridian Flow does not currently support hooks`;
    case "mcp-not-run":
      return t`Meridian Flow does not currently support MCP servers in packages. Add them in Settings → Connections.`;
    case "non-text":
      return t`Not a text file`;
    case "too-large":
      return t`Over 2 MB`;
    case "link":
      return t`Meridian Flow does not currently support symbolic links`;
    case "unstable-path":
      return t`Meridian Flow does not support this file name`;
    case "plugin-not-in-tree":
      return t`Not in this repository`;
    default:
      return reason;
  }
}

export function openAgentsManager(
  projectId: string,
  selection?: Extract<AgentsManagerSelection, { kind: "package" }>,
) {
  const current = read(projectId);
  write(projectId, { ...current, open: true, selection: selection ?? null });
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

export function backToAgentsManagerList(projectId: string) {
  cancelImportInspect(projectId);
  write(projectId, { ...read(projectId), selection: null });
}

export function backToImportSource(projectId: string) {
  const current = read(projectId);
  abortInspect(projectId);
  if (current.phase.kind !== "review") return;
  write(projectId, {
    ...current,
    phase: { kind: "paste", url: current.phase.url, error: null },
  });
}

export function openAgentImport(projectId: string, defaultLevel: AgentsLevel = "project") {
  abortInspect(projectId);
  write(projectId, {
    ...read(projectId),
    open: true,
    selection: { kind: "import" },
    defaultLevel,
    phase: { kind: "paste", url: "", error: null },
  });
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
  options: { plugin?: string; canEditSpace?: boolean } = {},
) {
  const url = "url" in source ? normalizeImportUrl(source.url) : "";
  if ("url" in source && !url) return;
  const current = read(projectId);
  const previous =
    current.phase.kind === "review" && source === current.phase.source ? current.phase : undefined;
  const level = resolveImportLevel(
    previous?.level ?? current.defaultLevel,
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
          ...(previous && { digest: previous.review.revision.commit }),
        }
      : { ...fields, url, ...(previous && { revision: previous.review.revision }) };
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
          level: response.level,
          error: null,
        }
      : failed(importFetchErrorMessage(response.error.code));
  } catch (error) {
    phase = failed(
      error instanceof ImportUploadError
        ? error.message
        : "upload" in source
          ? t`Couldn't check the upload. Try again.`
          : t`Couldn't reach the package source right now. Try again.`,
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

export function setImportLevel(projectId: string, level: AgentsLevel) {
  const current = read(projectId);
  if (current.phase.kind !== "review" || current.phase.checking) return;
  if (current.phase.level === level) return;
  write(projectId, { ...current, phase: { ...current.phase, level } });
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
    preview: ImportPreview,
  ) => Promise<{ id: string } | undefined> | undefined,
) {
  const current = read(projectId);
  if (current.phase.kind !== "review" || current.phase.checking) return;
  const { source, url, review, selected, level } = current.phase;
  if (review.items.length && !selected.size) return;
  const request = {
    ...(selected.size !== review.items.length ? { selection: [...selected] } : {}),
    ...(review.plugin ? { hint: { plugin: review.plugin } } : {}),
  };
  const folder = review.levels[level]?.folder ?? review.folder;
  const dependencies = review.levels[level]?.dependencies ?? review.dependencies;
  const selectedItems = review.items.filter(({ sourcePath }) => selected.has(sourcePath));
  const preview: ImportPreview = {
    packages: [
      {
        folder,
        title: review.title,
        url: "url" in source ? url : null,
        version: review.revision.version ?? null,
        commit: review.revision.commit,
        chosen: true,
        ...("upload" in source ? { uploadName: source.upload } : {}),
        requiredBy: [],
        items: selectedItems.map((item) => ({
          kind: item.kind,
          slug: item.name,
          name: item.name,
          description: item.description,
          path: agentFilePath(folder, item.kind, item.name),
        })),
      },
      ...dependencies.map((dep) => ({
        folder: dep.folder,
        title: dep.title,
        url: dep.url ?? null,
        version: dep.version ?? null,
        commit: "",
        chosen: false,
        requiredBy: [folder],
        items: dep.items.map((item) => ({
          kind: item.kind,
          slug: item.name,
          name: item.name,
          description: item.description,
          path: agentFilePath(dep.folder, item.kind, item.name),
        })),
      })),
    ],
  };
  const record = await submit(
    { level, folder },
    "upload" in source
      ? {
          ...request,
          source: { kind: "upload", digest: review.revision.commit },
          uploadName: source.upload,
        }
      : { ...request, source: { kind: "url", url, revision: review.revision } },
    review.title,
    preview,
  );
  const latest = read(projectId);
  if (record && latest.phase === current.phase)
    write(projectId, {
      ...latest,
      selection: { kind: "package", pkg: { level, folder } },
      phase: INITIAL_PASTE,
    });
}

export function useAgentsManagerState(projectId: string): AgentsManagerState {
  return useSyncExternalStore(
    subscribe,
    () => read(projectId),
    () => DEFAULT_STATE,
  );
}
