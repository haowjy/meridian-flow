import type { CommandDriver, CommandKind, CommandRecord } from "@meridian/command-driver";
import type { StoredResult } from "@meridian/contracts/commands";
import type { ProjectDto as Project, ProjectTemplate } from "@meridian/contracts/projects";
import {
  API_ONBOARDING_PATH,
  API_PROJECTS_PATH,
  apiProjectPath,
  type OnboardingAnswers,
} from "@meridian/contracts/protocol";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import type { CommandDomain } from "@/client/commands/driver-context";
import { useCommandDriver } from "@/client/commands/driver-context";
import { upsertProjectInList } from "./project-list-cache";
import { projectIdOfQueryKey, projectQueryKeys } from "./project-query-keys";
import { projectRenames, renameCommand } from "./rename-command";
import { rereadThenObserve } from "./when-read";

export const PROJECT_CREATE_KIND = "project_create";

export const ONBOARDING_COMPLETE_KIND = "onboarding_complete";

export const PROJECT_RENAME_KIND = "project_rename";

type ProjectRenameBody = { projectId: string; title: string };

export type ProjectCreateBody = {
  id: string;
  title: string;
  userId: string;
  template?: ProjectTemplate;
};

export type OnboardingCompleteBody = {
  id: string;
  title: string;
  userId: string;
  answers: OnboardingAnswers;
  idea: string | null;
};

export function isProjectCreateKind(kind: string): boolean {
  return kind === PROJECT_CREATE_KIND || kind === ONBOARDING_COMPLETE_KIND;
}

type ProjectResult = Project | (StoredResult & { project?: Project });

export type ProjectCreation = {
  recordId: string;
  projectId: string;
  title: string;
  state: CommandRecord["state"];
  project?: Project;
  code: string | null;
};

export const projectLane = (projectId: string) => `project:${projectId}`;

export function projectCreationOf(record: CommandRecord): ProjectCreation | null {
  if (!isProjectCreateKind(record.kind)) return null;
  const body = record.body as ProjectCreateBody | OnboardingCompleteBody;
  const result =
    record.state === "done" ? (record.outcome?.result as ProjectResult | undefined) : undefined;
  const project = result && ("project" in result ? result.project : (result as Project));
  return {
    recordId: record.id,
    projectId: body.id,
    title: body.title,
    state: record.state,
    project: project?.id ? project : undefined,
    code: record.outcome?.status === "never" ? (record.outcome.code ?? null) : null,
  };
}

export function pendingProject(
  { id, title, userId }: ProjectCreateBody,
  now = new Date().toISOString(),
): Project {
  return {
    id,
    userId,
    title,
    isPersonal: false,
    description: null,
    slug: null,
    settings: {},
    lastActivityAt: now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
}

export function unsettledProjectCreation(
  records: readonly CommandRecord[],
  projectId: string,
): ProjectCreation | undefined {
  const creation = projectCreationFor(records, projectId);
  return creation?.state === "done" ? undefined : creation;
}

export function projectCreationFor(
  records: readonly CommandRecord[],
  projectId: string,
): ProjectCreation | undefined {
  let found: ProjectCreation | undefined;
  for (const record of records) {
    const creation = projectCreationOf(record);
    if (creation?.projectId === projectId) found = creation;
  }
  return found;
}

type AccountJournal = { driver: CommandDriver; opened: Promise<void> };

const journals = new Map<string, AccountJournal>();
let mountedAccount: string | null = null;

export type OnboardingHandoff = {
  onSettled: () => void;
  onDiscard?: () => void;
};

const onboardingHandoffs = new Map<string, OnboardingHandoff>();

export function registerOnboardingHandoff(projectId: string, handoff: OnboardingHandoff): void {
  onboardingHandoffs.set(projectId, handoff);
}

export function clearOnboardingHandoff(projectId: string): void {
  onboardingHandoffs.delete(projectId);
}

export function discardOnboardingHandoff(projectId: string): void {
  const handoff = onboardingHandoffs.get(projectId);
  if (!handoff) return;
  onboardingHandoffs.delete(projectId);
  handoff.onDiscard?.();
}

function pendingCreationIn(
  accountId: string | null,
  projectId: string,
): ProjectCreation | undefined {
  const driver = accountId === null ? undefined : journals.get(accountId)?.driver;
  return driver ? unsettledProjectCreation(driver.getSnapshot().records, projectId) : undefined;
}

export const readPendingProjectCreation = (projectId: string) =>
  pendingCreationIn(mountedAccount, projectId);

async function openJournal(accountId: string | null): Promise<CommandDriver | undefined> {
  if (accountId === null) return undefined;
  const journal = journals.get(accountId);
  // The account layout opens the journal; with no layout mounted, waiting would block the load that mounts it.
  if (!journal) return undefined;
  await journal.opened;
  return journal.driver;
}

export async function awaitPendingProjectCreation(
  accountId: string,
  projectId: string,
): Promise<ProjectCreation | undefined> {
  const driver = await openJournal(accountId);
  return driver ? unsettledProjectCreation(driver.getSnapshot().records, projectId) : undefined;
}

export async function awaitActiveOnboardingCompletion(accountId: string): Promise<boolean> {
  const driver = await openJournal(accountId);
  if (!driver) return false;
  return driver
    .getSnapshot()
    .records.some(
      (record) =>
        record.kind === ONBOARDING_COMPLETE_KIND &&
        (record.state === "sending" || record.state === "done"),
    );
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export async function waitForProjectCreation(
  projectId: string,
  signal?: AbortSignal,
): Promise<Project | null> {
  const driver = await raceAbort(openJournal(mountedAccount), signal);
  if (!driver) return null;
  const current = projectCreationFor(driver.getSnapshot().records, projectId);
  if (!current || current.state === "done") return current?.project ?? null;
  if (current.state === "never") {
    throw new Error(current.code ?? "Project creation failed");
  }
  const settled = await raceAbort(driver.whenSettled(current.recordId), signal);
  if (!settled) return null;
  const creation = projectCreationOf(settled);
  if (creation?.state === "never") {
    throw new Error(creation.code ?? "Project creation failed");
  }
  return creation?.project ?? null;
}

export const projectProjectTitles = <Item extends Project>(
  records: readonly CommandRecord[],
  projects: Item[],
) =>
  projectRenames(
    records,
    PROJECT_RENAME_KIND,
    (body) => (body as ProjectRenameBody).projectId,
    projects,
  );

export function useRenameProject(projectId: string): (title: string) => Promise<void> {
  const driver = useCommandDriver();
  return useCallback(
    (title: string) =>
      renameCommand(driver, {
        kind: PROJECT_RENAME_KIND,
        lanes: [projectLane(projectId)],
        body: { projectId, title: title.trim() } satisfies ProjectRenameBody,
      }),
    [driver, projectId],
  );
}

export function projectDomain(
  client: QueryClient,
  options?: { onOnboardingSettled?: () => void },
): CommandDomain {
  let bound: CommandDriver | null = null;
  const settleCreatedProject = (record: CommandRecord) => {
    const creation = projectCreationOf(record);
    if (creation?.state !== "done" || !creation.project) return;
    upsertProjectInList(client, creation.project);
    client.setQueryData(projectQueryKeys.detail(creation.projectId), creation.project);
    // A function-valued `enabled` that turns true does not make TanStack fetch: the reads
    // this project's create held back start now.
    void client.refetchQueries({
      type: "active",
      predicate: (query) =>
        projectIdOfQueryKey(query.queryKey) === creation.projectId &&
        query.state.data === undefined,
    });
  };
  const kinds: Record<string, CommandKind> = {
    [PROJECT_CREATE_KIND]: {
      version: 1,
      migrate: (body) => body as ProjectCreateBody,
      holdsLane: true,
      request: ({ body }) => {
        const { id, title, template } = body as ProjectCreateBody;
        return {
          method: "POST",
          path: API_PROJECTS_PATH,
          body: template ? { id, title, template } : { id, title },
        };
      },
      onSettled: settleCreatedProject,
    },
    [ONBOARDING_COMPLETE_KIND]: {
      version: 1,
      migrate: (body) => body as OnboardingCompleteBody,
      holdsLane: true,
      request: ({ body }) => {
        const { id, answers, idea } = body as OnboardingCompleteBody;
        return {
          method: "POST",
          path: API_ONBOARDING_PATH,
          body: { id, answers, idea },
        };
      },
      onSettled: (record) => {
        settleCreatedProject(record);
        if (record.state !== "done") return;
        options?.onOnboardingSettled?.();
        const { id } = record.body as OnboardingCompleteBody;
        const handoff = onboardingHandoffs.get(id);
        if (!handoff) return;
        onboardingHandoffs.delete(id);
        handoff.onSettled();
      },
    },
    [PROJECT_RENAME_KIND]: {
      version: 1,
      migrate: (body) => body as ProjectRenameBody,
      request: ({ body }) => {
        const { projectId, title } = body as ProjectRenameBody;
        return { method: "PATCH", path: apiProjectPath(projectId), body: { title } };
      },
      onSettled: (record) => {
        const { projectId } = record.body as ProjectRenameBody;
        rereadThenObserve(client, bound, (each) => each.id === record.id, [
          { queryKey: projectQueryKeys.list, exact: true },
          { queryKey: projectQueryKeys.detail(projectId), exact: true },
        ]);
      },
    },
  };
  return {
    kinds,
    bind: (driver, accountId, opened = Promise.resolve()) => {
      bound = driver;
      journals.set(accountId, { driver, opened: opened.catch(() => undefined) });
      mountedAccount = accountId;
      return () => {
        if (bound === driver) bound = null;
        if (journals.get(accountId)?.driver !== driver) return;
        journals.delete(accountId);
        if (mountedAccount === accountId) {
          mountedAccount = null;
          onboardingHandoffs.clear();
        }
      };
    },
  };
}
