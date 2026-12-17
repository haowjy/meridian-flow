import { t } from "@lingui/core/macro";
import type { CommandKind, CommandRecord } from "@meridian/command-driver";
import {
  type AgentFiles,
  type AgentPackageStatus,
  type AgentsLevel,
  type ImportCommandRequest,
  importPackageResponseSchema,
  type RevertPackageRequest,
} from "@meridian/contracts/agents";
import type { CommandLookupResponse } from "@meridian/contracts/commands";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAccountId, useDocumentSessionRegistry } from "@/client/account/account-context";
import { getJson } from "@/client/api/http-client";
import {
  type CommandDomain,
  useCommandDriver,
  useCommands,
} from "@/client/commands/driver-context";
import { notifyFailure } from "@/components/app/failure-toast";
import type {
  DocumentSessionRegistryPort,
  RoomAcknowledgement,
} from "@/core/editor/document-session-registry";
import type { TreeDeletion } from "@/core/project-tree/tree-undo";
import { agentFilesKey, invalidateAgentReads } from "./agent-files-cache";
import { whenRead } from "./when-read";

const PATHS = {
  agent_save: "/save",
  agent_revert: "/revert",
  agent_update: "/imports/update",
  agent_import: "/imports",
  agent_undo: "/undo",
} as const;

export type AgentCommandKind = keyof typeof PATHS;
export type AgentUndoneAction = "save" | "import" | "update" | "discard" | "restore";
type Ref = { level: AgentsLevel; folder: string };
type Request = {
  agent_save: Ref & { path?: string };
  agent_revert: Pick<RevertPackageRequest, "to" | "paths">;
  agent_update: Ref;
  agent_import: Omit<ImportCommandRequest, "level" | "projectId">;
  agent_undo: { commandId: string };
};

export type AgentActionSurface =
  | "sidebar"
  | "package"
  | "manager"
  | "chat"
  | `file:${string}`
  | `changes:${string}`;

export type ImportPreviewItem = {
  kind: "agent" | "skill";
  slug: string;
  name: string;
  description: string;
  path: string;
};

export type ImportPreviewPackage = {
  folder: string;
  title: string;
  url: string | null;
  version: string | null;
  commit: string;
  chosen: boolean;
  uploadName?: string;
  requiredBy: string[];
  items: ImportPreviewItem[];
};

export type ImportPreview = {
  packages: ImportPreviewPackage[];
};

type AgentCommandBody<K extends AgentCommandKind> = {
  ref: Ref;
  projectId: string;
  surface: AgentActionSurface;
  sessionId?: string;
  request: Request[K];
  title?: string;
  preview?: ImportPreview;
  undoes?: AgentUndoneAction;
  removes?: readonly Ref[];
  rooms?: readonly RoomAcknowledgement[];
};

export type AgentCommand<K extends AgentCommandKind = AgentCommandKind> = CommandRecord<
  AgentCommandBody<K>
> & { kind: K };

function isAgentCommand(record: CommandRecord): record is AgentCommand {
  return Object.hasOwn(PATHS, record.kind);
}

let sessionId: string | undefined;
const isLocal = (record: AgentCommand) =>
  sessionId !== undefined && record.body.sessionId === sessionId;
type TreeOffer = {
  kind: "tree";
  since: number;
  ref: Ref;
  projectId: string;
  title: string;
  undo(): void;
  dismiss(): void;
};
type UndoOffer = TreeOffer | { kind: "command"; since: number; record: AgentCommand };
type Offers = Readonly<Record<string, UndoOffer>>;
const NO_OFFERS: Offers = {};
const offersKey = (accountId: string) => ["agent-undo-offers", accountId] as const;

export type PendingPackageDelete = {
  ref: Ref;
  projectId: string;
  since: number;
};
type PendingDeletes = Readonly<Record<string, PendingPackageDelete>>;
const NO_PENDING_DELETES: PendingDeletes = {};
const pendingDeletesKey = (accountId: string) => ["agent-pending-deletes", accountId] as const;

const chatUndoKey = (accountId: string, commandId?: string) =>
  ["agent-chat-undo", accountId, commandId] as const;

function updateOffer(
  client: QueryClient,
  accountId: string,
  lane: string,
  update: (previous: UndoOffer | undefined) => UndoOffer | undefined,
) {
  client.setQueryData<Offers>(offersKey(accountId), (offers = NO_OFFERS) => {
    const next = update(offers[lane]);
    if (next === offers[lane]) return offers;
    if (next) return { ...offers, [lane]: next };
    const { [lane]: _, ...rest } = offers;
    return rest;
  });
}

function updatePendingDelete(
  client: QueryClient,
  accountId: string,
  lane: string,
  update: (previous: PendingPackageDelete | undefined) => PendingPackageDelete | undefined,
) {
  client.setQueryData<PendingDeletes>(
    pendingDeletesKey(accountId),
    (pending = NO_PENDING_DELETES) => {
      const next = update(pending[lane]);
      if (next === pending[lane]) return pending;
      if (next) return { ...pending, [lane]: next };
      const { [lane]: _, ...rest } = pending;
      return rest;
    },
  );
}

function clearTreeOffersFor(
  client: QueryClient,
  accountId: string,
  projectId: string,
  ref: Ref,
  preview?: ImportPreview,
) {
  const lanes = new Set<string>([packageLane(ref, projectId)]);
  if (preview) {
    for (const pkg of preview.packages) {
      lanes.add(packageLane({ level: ref.level, folder: pkg.folder }, projectId));
    }
  }
  client.setQueryData<Offers>(offersKey(accountId), (offers = NO_OFFERS) => {
    let next: Record<string, UndoOffer> | null = null;
    for (const lane of lanes) {
      if (offers[lane]?.kind === "tree") {
        next ??= { ...offers };
        delete next[lane];
      }
    }
    return next ?? offers;
  });
  client.setQueryData<PendingDeletes>(
    pendingDeletesKey(accountId),
    (pending = NO_PENDING_DELETES) => {
      let next: Record<string, PendingPackageDelete> | null = null;
      for (const lane of lanes) {
        if (pending[lane]) {
          next ??= { ...pending };
          delete next[lane];
        }
      }
      return next ?? pending;
    },
  );
}

export function useChatSaveUndo(commandId: string | undefined, enabled: boolean) {
  const accountId = useAccountId();
  return useQuery({
    queryKey: chatUndoKey(accountId, commandId),
    enabled: Boolean(commandId) && enabled,
    queryFn: async ({ signal }) => {
      const result = await getJson<CommandLookupResponse>(`/api/commands/${commandId}`, { signal });
      return (
        result.status === "stored" &&
        result.outcome.status === "done" &&
        canUndo(result.outcome.result)
      );
    },
  }).data;
}

export function agentCommandDomain(
  client: QueryClient,
  registry: DocumentSessionRegistryPort,
): CommandDomain {
  let onSettled: NonNullable<CommandKind["onSettled"]> | undefined;
  const kinds: Record<string, CommandKind<AgentCommandBody<AgentCommandKind>>> = {};
  for (const kind of Object.keys(PATHS) as AgentCommandKind[]) {
    kinds[kind] = {
      version: 1,
      migrate: (body) => body as AgentCommandBody<AgentCommandKind>,
      request: ({ body: { request, ref, projectId } }) => ({
        method: "POST",
        path: `/api/agents${PATHS[kind]}`,
        body:
          kind === "agent_undo"
            ? { originalCommandId: (request as Request["agent_undo"]).commandId }
            : {
                level: ref.level,
                ...((ref.level === "project" || kind === "agent_save") &&
                  projectId && { projectId }),
                ...(kind === "agent_revert" && { folder: ref.folder }),
                ...request,
              },
      }),
      async ready({ body: { projectId, rooms } }, signal) {
        return rooms?.length
          ? registry.whenSentAcknowledged(projectId as ProjectId, rooms, signal)
          : true;
      },
      onSettled: (record) => onSettled?.(record),
      retireEarlier: (record, earlier) =>
        isAgentCommand(earlier) &&
        earlier.body.sessionId === record.body.sessionId &&
        earlier.lanes[0] === record.lanes[0],
    };
  }
  return {
    kinds: kinds as Record<string, CommandKind>,
    bind(driver, accountId) {
      const pending = new Map<string | null, AgentCommand[]>();
      const settled = (record: CommandRecord) => {
        if (!isAgentCommand(record)) return;
        if (isLocal(record) && record.state === "done") {
          clearTreeOffersFor(
            client,
            accountId,
            record.body.projectId,
            record.body.ref,
            record.body.preview,
          );
          if (record.body.surface !== "chat")
            updateOffer(client, accountId, record.lanes[0], (previous) => {
              if (previous && previous.since > record.since) return previous;
              return canUndo(record.outcome?.result)
                ? { kind: "command", since: record.since, record }
                : undefined;
            });
          else if (record.kind === "agent_undo")
            void client.invalidateQueries({
              queryKey: chatUndoKey(
                accountId,
                (record as AgentCommand<"agent_undo">).body.request.commandId,
              ),
            });
        }
        const needsFlush = pending.size === 0;
        const scope = record.body.ref.level === "user" ? null : record.body.projectId;
        const batch = pending.get(scope);
        if (batch) batch.push(record);
        else pending.set(scope, [record]);
        if (needsFlush) queueMicrotask(flush);
      };
      function flush() {
        if (onSettled !== settled) return;
        const affected = new Set<string>();
        for (const [scope, batch] of pending) {
          const filters =
            scope === null
              ? {
                  queryKey: ["projects"],
                  predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
                    queryKey[2] === "agent-files" && queryKey[3] === accountId,
                }
              : { queryKey: [...agentFilesKey(scope), accountId] };
          const done = new Set(batch.filter(({ state }) => state === "done").map(({ id }) => id));
          void client.cancelQueries(filters).then(() => {
            if (onSettled !== settled) return;
            const seen = whenRead(client, filters);
            void client.invalidateQueries({ ...filters, refetchType: "active" });
            if (done.size) void seen.then(() => driver.observe(({ id }) => done.has(id)));
          });
          for (const { body } of batch) affected.add(body.projectId);
        }
        pending.clear();
        for (const projectId of affected)
          void invalidateAgentReads(client, projectId, accountId, { files: false });
      }
      onSettled = settled;
      return () => {
        onSettled = undefined;
      };
    },
  };
}

export function useAgentCommandRecords(projectId: string) {
  const commands = useCommands();
  return useMemo(
    () =>
      commands.filter(
        (record): record is AgentCommand =>
          isAgentCommand(record) &&
          (record.body.ref.level === "user" || record.body.projectId === projectId),
      ),
    [commands, projectId],
  );
}

export const sameAgentPackage = (a: Ref, b: Ref) => a.level === b.level && a.folder === b.folder;

const packageLane = (ref: Ref, projectId: string) =>
  `agents:${ref.level}:${ref.level === "user" ? "account" : projectId}:${ref.folder}`;

export function usePendingPackageDeletes(projectId: string): readonly PendingPackageDelete[] {
  const client = useQueryClient();
  const accountId = useAccountId();
  const { data: pendingDeletes } = useQuery({
    queryKey: pendingDeletesKey(accountId),
    queryFn: () =>
      client.getQueryData<PendingDeletes>(pendingDeletesKey(accountId)) ?? NO_PENDING_DELETES,
    initialData: NO_PENDING_DELETES,
    enabled: false,
    gcTime: Number.POSITIVE_INFINITY,
  });
  return useMemo(
    () =>
      Object.values(pendingDeletes).filter(
        (entry) => entry.ref.level === "user" || entry.projectId === projectId,
      ),
    [pendingDeletes, projectId],
  );
}

export function useAgentCommands(
  projectId: string,
  surface: AgentActionSurface,
  documentId?: string,
) {
  const registry = useDocumentSessionRegistry();
  const driver = useCommandDriver();
  const commands = useAgentCommandRecords(projectId);
  const client = useQueryClient();
  const accountId = useAccountId();
  const { data: offers } = useQuery({
    queryKey: offersKey(accountId),
    queryFn: () => client.getQueryData<Offers>(offersKey(accountId)) ?? NO_OFFERS,
    initialData: NO_OFFERS,
    enabled: false,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const { records, latest, receipts } = useMemo(() => {
    const records = commands
      .filter((record) => !record.projectionOnly && isLocal(record))
      .sort((a, b) => a.seq - b.seq);
    const latest = new Map(records.map((record) => [record.lanes[0], record]));
    const unfinished = new Map<string, AgentCommand>();
    for (const record of commands)
      if (!record.projectionOnly && record.state !== "done" && !latest.has(record.lanes[0]))
        unfinished.set(record.lanes[0], record);
    return {
      records,
      latest,
      receipts: [...unfinished.values(), ...latest.values()],
    };
  }, [commands]);
  function input<K extends AgentCommandKind>(
    kind: K,
    ref: Ref,
    request: Request[K],
    title?: string,
    source = surface,
    options?: { preview?: ImportPreview; undoes?: AgentUndoneAction; removes?: readonly Ref[] },
  ) {
    sessionId ??= crypto.randomUUID();
    const rooms =
      documentId && (kind === "agent_save" || kind === "agent_revert")
        ? registry.unacknowledgedRooms(
            projectId as ProjectId,
            (room) => room.kind === "live" && room.documentId === (documentId as DocumentId),
          )
        : undefined;
    return {
      kind,
      lanes: [packageLane(ref, projectId)],
      body: {
        ref,
        request,
        projectId,
        surface: source,
        title,
        preview: options?.preview,
        undoes: options?.undoes,
        removes: options?.removes,
        rooms,
        sessionId,
      },
    };
  }
  const report = (detail: unknown) =>
    notifyFailure({ key: "agent-command-journal", title: t`Couldn't save to this device`, detail });
  function offerOn(lane: string) {
    const record = latest.get(lane);
    const offer = offers[lane];
    if (offer?.kind === "tree") return !record || record.since <= offer.since ? offer : undefined;
    return offer?.record.id === record?.id ? offer : undefined;
  }
  return {
    records,
    receipts,
    undoOffer: (ref: Ref) => offerOn(packageLane(ref, projectId)),
    treeOffers: Object.entries(offers).flatMap(([lane, offer]) =>
      offer.kind === "tree" &&
      (offer.ref.level === "user" || offer.projectId === projectId) &&
      offerOn(lane)
        ? [{ lane, offer }]
        : [],
    ),
    rememberDelete(ref: Ref, title: string, deletion: TreeDeletion) {
      const lane = packageLane(ref, projectId);
      for (const r of records) {
        if (r.lanes[0] === lane && r.state !== "sending") {
          void driver?.dismiss(r.id).catch(report);
        }
      }
      const since = Date.now();
      const clearPendingDelete = () =>
        updatePendingDelete(client, accountId, lane, (previous) =>
          previous?.since === since ? undefined : previous,
        );
      const closeOffer = () =>
        updateOffer(client, accountId, lane, (previous) =>
          previous?.kind === "tree" && previous.dismiss === closeOffer ? undefined : previous,
        );
      const end = () => {
        closeOffer();
        clearPendingDelete();
      };
      const offer: TreeOffer = {
        kind: "tree",
        since,
        ref,
        projectId,
        title,
        undo: () => {
          end();
          deletion.undo();
        },
        dismiss: closeOffer,
      };
      updatePendingDelete(client, accountId, lane, () => ({ ref, projectId, since }));
      updateOffer(client, accountId, lane, () => offer);
      deletion.onEnd(end);
    },
    record<K extends AgentCommandKind>(kind: K, ref: Ref, match?: (body: Request[K]) => boolean) {
      return commands.findLast(
        (r) =>
          !r.projectionOnly &&
          r.kind === kind &&
          r.body.surface === surface &&
          sameAgentPackage(ref, r.body.ref) &&
          (!match || match(r.body.request as Request[K])),
      ) as AgentCommand<K> | undefined;
    },
    submit<K extends AgentCommandKind>(
      kind: K,
      ref: Ref,
      request: Request[K],
      title?: string,
      preview?: ImportPreview,
    ) {
      clearTreeOffersFor(client, accountId, projectId, ref, preview);
      return driver
        ?.submit(input(kind, ref, request, title, surface, { preview }))
        .catch((error) => {
          report(error);
          return undefined;
        });
    },
    undo(record: AgentCommand) {
      clearTreeOffersFor(client, accountId, projectId, record.body.ref);
      const undoes: AgentUndoneAction | undefined =
        record.kind === "agent_save"
          ? "save"
          : record.kind === "agent_import"
            ? "import"
            : record.kind === "agent_update"
              ? "update"
              : record.kind === "agent_revert"
                ? (record as AgentCommand<"agent_revert">).body.request.to === "saved"
                  ? "discard"
                  : "restore"
                : undefined;
      const removes = removedByUndo(record);
      void driver
        ?.submit(
          input(
            "agent_undo",
            record.body.ref,
            { commandId: record.sendId },
            record.body.title,
            record.body.surface,
            { undoes, removes },
          ),
        )
        .catch(report);
    },
    saveAll(refs: readonly Ref[]) {
      for (const ref of refs) clearTreeOffersFor(client, accountId, projectId, ref);
      void driver
        ?.submitMany(
          refs.map(({ level, folder }) => {
            const ref = { level, folder };
            return input("agent_save", ref, ref);
          }),
        )
        .catch(report);
    },
    retry: (id: string) => void driver?.retry(id).catch(report),
    dismiss(record: AgentCommand) {
      updateOffer(client, accountId, record.lanes[0], (previous) =>
        previous?.kind === "command" && previous.record.id === record.id ? undefined : previous,
      );
      void driver?.dismiss(record.id).catch(report);
    },
  };
}

function settledImportFolder(record: Pick<CommandRecord, "state" | "outcome">): string | null {
  if (record.state !== "done") return null;
  const parsed = importPackageResponseSchema.safeParse(record.outcome?.result);
  return parsed.success && parsed.data.ok ? parsed.data.folder : null;
}

function isActiveImportOverlay(
  record: AgentCommand,
  readStartedAt: number,
): record is AgentCommand<"agent_import"> {
  if (record.kind !== "agent_import" || !record.body.preview) return false;
  if (record.state === "sending") return true;
  if (record.state !== "done" || record.observed || readStartedAt > (record.settledAt ?? 0)) {
    return false;
  }
  return settledImportFolder(record) !== null;
}

function projectImports(
  base: AgentFiles,
  imports: readonly AgentCommand<"agent_import">[],
): AgentFiles {
  const packages = [...base.packages];
  const files = [...base.files];
  for (const record of imports) {
    const preview = record.body.preview;
    if (!preview) continue;
    const level = record.body.ref.level;
    const settledFolder = settledImportFolder(record);
    for (const [index, entry] of preview.packages.entries()) {
      const folder = index === 0 && settledFolder ? settledFolder : entry.folder;
      const existingIdx = packages.findIndex((pkg) => pkg.level === level && pkg.folder === folder);
      const existing = existingIdx >= 0 ? packages[existingIdx] : undefined;
      const requiredBy = existing?.import?.requiredBy.length
        ? [...new Set([...existing.import.requiredBy, ...entry.requiredBy])]
        : [...entry.requiredBy];
      const projectedPkg: AgentPackageStatus = {
        level,
        folder,
        state: "saved",
        import: {
          title: entry.title,
          url: entry.url,
          version: entry.version,
          commit: entry.commit,
          chosen: Boolean(existing?.import?.chosen) || entry.chosen,
          ...(entry.uploadName ? { uploadName: entry.uploadName } : {}),
          requiredBy,
          deleted: [],
        },
        savedAt: existing?.savedAt ?? null,
        saveId: existing?.saveId ?? null,
        changes: [],
        findings: [],
      };
      if (existingIdx >= 0) packages[existingIdx] = projectedPkg;
      else packages.push(projectedPkg);

      for (let i = files.length - 1; i >= 0; i--) {
        const file = files[i];
        if (file && file.level === level && file.path.startsWith(folder)) {
          files.splice(i, 1);
        }
      }
      for (const item of entry.items) {
        const path =
          index === 0 && settledFolder && item.path.startsWith(entry.folder)
            ? `${settledFolder}${item.path.slice(entry.folder.length)}`
            : item.path;
        files.push({
          kind: item.kind,
          slug: item.slug,
          level,
          path,
          unavailableReasons: [],
          nameWarnings: [],
          savedNameWarnings: [],
          saved: true,
          pickable: true,
          shadows: [],
          hiddenBy: null,
          change: null,
        });
      }
    }
  }
  return { ...base, packages, files };
}

function removedByUndo(record: AgentCommand): Ref[] | undefined {
  if (
    (record.kind !== "agent_import" && record.kind !== "agent_update") ||
    record.state !== "done"
  ) {
    return undefined;
  }
  const parsed = importPackageResponseSchema.safeParse(record.outcome?.result);
  if (!parsed.success || !parsed.data.ok) return undefined;
  if (parsed.data.status === "imported") {
    return parsed.data.packages.map(({ level, folder }) => ({ level, folder }));
  }
  if (parsed.data.status === "updated") {
    const level = record.body.ref.level;
    const added = parsed.data.packages
      .filter(({ change }) => change === "added")
      .map(({ folder }) => ({ level, folder }));
    return added.length ? added : undefined;
  }
  return undefined;
}

function isActiveOverlayRecord(record: AgentCommand, readStartedAt: number): boolean {
  return (
    record.state === "sending" ||
    (record.state === "done" && !record.observed && readStartedAt <= (record.settledAt ?? 0))
  );
}

function projectRemovals(
  base: AgentFiles,
  directRemovals: readonly Ref[],
  cascadeRemovals: readonly Ref[],
): AgentFiles {
  const removed = [...directRemovals, ...cascadeRemovals];
  if (cascadeRemovals.length) {
    const deletedTitlesByLevel = new Map<AgentsLevel, Set<string>>();
    for (const ref of cascadeRemovals) {
      const pkg = base.packages.find((candidate) => sameAgentPackage(candidate, ref));
      const title = pkg?.import?.title;
      if (!title) continue;
      let titles = deletedTitlesByLevel.get(ref.level);
      if (!titles) {
        titles = new Set();
        deletedTitlesByLevel.set(ref.level, titles);
      }
      titles.add(title);
    }
    for (const pkg of base.packages) {
      const deletedTitles = deletedTitlesByLevel.get(pkg.level);
      if (
        !deletedTitles ||
        !pkg.folder ||
        !pkg.import ||
        pkg.import.chosen ||
        pkg.import.requiredBy.length === 0
      ) {
        continue;
      }
      if (pkg.import.requiredBy.every((title) => deletedTitles.has(title))) {
        removed.push({ level: pkg.level, folder: pkg.folder });
      }
    }
  }
  const isRemoved = (ref: Ref) => removed.some((target) => sameAgentPackage(target, ref));
  return {
    ...base,
    packages: base.packages.filter((pkg) => !isRemoved(pkg)),
    files: base.files.filter(
      (file) =>
        !removed.some((ref) => file.level === ref.level && file.path.startsWith(ref.folder)),
    ),
  };
}

export function projectAgentFiles(
  files: AgentFiles | null,
  records: readonly AgentCommand[],
  readStartedAt: number,
  edit?: Ref & { path: string; since: number },
  pendingDeletes: readonly PendingPackageDelete[] = [],
) {
  const importOverlays = records.filter((r) => isActiveImportOverlay(r, readStartedAt));
  if (!files && !importOverlays.length) return null;
  const base: AgentFiles = files ?? { files: [], packages: [] };
  const undoRemovals = records.flatMap((r) =>
    r.kind === "agent_undo" && r.body.removes?.length && isActiveOverlayRecord(r, readStartedAt)
      ? r.body.removes
      : [],
  );
  const deleteRemovals = pendingDeletes
    .filter((entry) => readStartedAt <= entry.since)
    .map((entry) => entry.ref);
  const overlays = records.filter(
    (r) =>
      isActiveOverlayRecord(r, readStartedAt) &&
      (r.kind === "agent_save" ||
        (r.kind === "agent_revert" && (r.body.request as Request["agent_revert"]).to === "saved")),
  );
  if (
    !importOverlays.length &&
    !undoRemovals.length &&
    !deleteRemovals.length &&
    !overlays.length &&
    !edit
  ) {
    return base;
  }
  const withImports = importOverlays.length ? projectImports(base, importOverlays) : base;
  const withRemovals =
    undoRemovals.length || deleteRemovals.length
      ? projectRemovals(withImports, undoRemovals, deleteRemovals)
      : withImports;
  if (!overlays.length && !edit) return withRemovals;
  const savedRemovals: Ref[] = [];
  const packages = withRemovals.packages.flatMap((pkg) => {
    const next =
      !edit || !sameAgentPackage(pkg, edit)
        ? overlays.reduce(projectPackage, pkg)
        : (() => {
            let status = pkg;
            let editApplied = false;
            const applyEdit = () => {
              editApplied = true;
              if (status.changes.some(({ path }) => path === edit.path)) return;
              status = {
                ...status,
                state: "unsaved",
                changes: [...status.changes, { path: edit.path, change: "changed" }],
              };
            };
            for (const command of overlays) {
              if (!editApplied && command.since >= edit.since) applyEdit();
              status = projectPackage(status, command);
            }
            if (!editApplied) applyEdit();
            return status;
          })();
    if (pkg.state === "removed" && next.state === "saved") {
      savedRemovals.push({ level: pkg.level, folder: pkg.folder });
      return [];
    }
    return [next];
  });
  return {
    ...withRemovals,
    packages,
    files: savedRemovals.length
      ? withRemovals.files.filter(
          (file) =>
            !savedRemovals.some(
              (ref) => file.level === ref.level && file.path.startsWith(ref.folder),
            ),
        )
      : withRemovals.files,
  };
}

function projectPackage(pkg: AgentPackageStatus, command: AgentCommand): AgentPackageStatus {
  if (!sameAgentPackage(pkg, command.body.ref)) return pkg;
  const paths =
    command.kind === "agent_save"
      ? [(command.body.request as Request["agent_save"]).path].filter((path) => path !== undefined)
      : (command.body.request as Request["agent_revert"]).paths;
  const inScope = (path: string) => !paths?.length || paths.includes(path);
  const errors = pkg.findings.filter(({ severity }) => severity === "error");
  const changes = pkg.changes.filter(
    ({ path }) => !inScope(path) || errors.some(({ file }) => pkg.folder + file === path),
  );
  return { ...pkg, changes, state: changes.length || errors.length ? "unsaved" : "saved" };
}

function canUndo(result: unknown) {
  return (result as { undoable?: boolean } | undefined)?.undoable === true;
}
