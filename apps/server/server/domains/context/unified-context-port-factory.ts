import type { DraftId } from "@meridian/contracts";
import { mountMode, visibleMountedPath } from "@meridian/contracts/address";
import {
  type SourceOwnerHandle,
  sourceMount,
  UNOWNED_SOURCE_SCHEMES,
} from "@meridian/contracts/protocol";
import type { ThreadId, UserId } from "@meridian/contracts/runtime";
import type { ResolvedWorkAuthority, WorkHandle } from "@meridian/contracts/works";
import type { Database } from "@meridian/database";
import { readOwnerFate } from "../../shared/draft-owner.js";
import { runInDrizzleTransaction } from "../../shared/drizzle-transaction.js";
import { confirmScopedEdits } from "../../shared/edit-confirmation.js";
import type { DocumentCreationAggregate, Drafts } from "../collab/index.js";
import { sourceDestination } from "../file-policy/index.js";
import type { TopPrimaryChatResolver } from "../threads/index.js";
import type { ScratchLineage, ScratchLineages, TreeList, TreeListStore } from "../tree/index.js";
import { contextSpaceMounts, resolveSpaceMount } from "../tree/index.js";
import { createDrizzleChatUploadsOwners } from "./adapters/chat-uploads-owners.js";
import { ContextFS, type ContextFSDeps } from "./adapters/context-fs/context-fs.js";
import type { ContextPlacement } from "./adapters/context-fs/placement.js";
import { createSourceTree } from "./adapters/context-fs/tree-writes.js";
import { createDrizzleOwnerLookup } from "./adapters/owner-lookup.js";
import { resolveHeldFolderUri } from "./adapters/project-context-availability.js";
import { createDrizzleScratchLineages } from "./adapters/scratch-lineages.js";
import type { ChatUploadsOwners } from "./chat-uploads-owners.js";
import { type ContextSourceBinding, createContextPortRouter } from "./context/router.js";
import { createContextDocumentStore, findNoWorkId } from "./context-document-store.js";
import type { ContextCopyCommandDeps } from "./copy/copy-command.js";
import { type CopyCommands, createCopyCommands } from "./copy/copy-commands.js";
import { bindOwners, type OwnerLookup } from "./owner-lookup.js";
import type { ContextSchemeAdapter } from "./ports/context-adapter.js";
import type {
  ContextCommandContext,
  ContextCommandTransaction,
} from "./ports/context-command-transaction.js";
import type {
  ContextPort,
  ContextScheme,
  CopySourceView,
  ThreadContextView,
  UploadsOwner,
  WorkScopedContextFsScheme,
} from "./ports/context-port.js";
import { createChatUploadsMount } from "./uploads/chat-uploads-mount.js";

const WORK_SCOPED_CONTEXTFS_SCHEMES: readonly WorkScopedContextFsScheme[] = ["scratch"];

export interface UnifiedContextPortFactory {
  lineages: ScratchLineages;
  topPrimaryChats: TopPrimaryChatResolver;
  chats: ChatUploadsOwners;
  chatFiles: OwnerLookup;
  resolveSpaceMount: (
    spaceId: string,
    userId: string,
    alias: string,
  ) => ReturnType<typeof resolveSpaceMount>;
  forProject(
    projectId: string,
    userId: string,
    workAuthorities: ReadonlyMap<WorkHandle, ResolvedWorkAuthority>,
    lineage?: ScratchLineage,
    chat?: UploadsOwner,
  ): ContextPort;
  forWork(
    authority: ResolvedWorkAuthority,
    projectId: string,
    userId: string,
    workAuthorities: ReadonlyMap<WorkHandle, ResolvedWorkAuthority>,
    thread?: ThreadContextView,
  ): ContextPort;
}

interface ContextStoreResolvers {
  lineages: ScratchLineages;
  chats: ChatUploadsOwners;
  chatFiles?: OwnerLookup;
  resolveNoWorkId(projectId: string): Promise<string>;
}

interface AdapterAssembly {
  links: ContextFSDeps["links"];
  storeResolvers: ContextStoreResolvers;
  documentSync: ContextFSDeps["documentSync"];
  documentCreation?: DocumentCreationAggregate;
  commandTransaction?: ContextCommandTransaction;
  thread?: ThreadContextView;
  treeLists: Pick<TreeListStore, "submit" | "read">;
  db: Database;
  owner: { projectId: string; userId: string };
}

function placementFor(
  assembly: AdapterAssembly,
  scheme: ContextScheme,
  mountedMode?: "read" | "edit",
): ContextPlacement {
  const { thread } = assembly;
  if (!thread || mountedMode === "read") return { kind: "live" };
  const destination =
    thread.destination ??
    sourceDestination(thread.writeMode, mountMode(sourceMount(scheme)), thread.draftOwner);
  const draft = {
    owner: thread.draftOwner.owner,
    draftId: thread.draftOwner.draftId,
    threadId: thread.threadId as ThreadId,
    userId: assembly.owner.userId as UserId,
  };
  if (destination.kind === "draft") return { kind: "draft", ...draft };
  return { kind: "live" };
}

function contextFsAdapter(
  assembly: AdapterAssembly,
  deps: Pick<ContextFSDeps, "scheme" | "holder" | "mountedMode">,
  list: TreeList,
  workId: string | null = null,
): ContextSchemeAdapter {
  const { commandTransaction } = assembly;
  return new ContextFS({
    ...deps,
    store: createContextDocumentStore(
      assembly.db,
      list,
      deps.mountedMode ? visibleMountedPath : undefined,
    ),
    commandTransaction: commandTransaction && {
      run: (operation, _scopes, options) =>
        commandTransaction.run(
          operation,
          [
            {
              scheme: deps.scheme,
              workId,
              projectId: list.kind === "account" ? undefined : list.projectId,
            },
          ],
          options,
        ),
    },
    writes: createSourceTree({
      store: assembly.treeLists,
      db: assembly.db,
      list,
      visiblePath: deps.mountedMode ? visibleMountedPath : undefined,
    }),
    userId: assembly.owner.userId,
    placement: placementFor(assembly, deps.scheme, deps.mountedMode),
    documentSync: assembly.documentSync,
    links: assembly.links,
    documentCreation: assembly.documentCreation,
    ...(assembly.thread ? { threadView: assembly.thread } : {}),
    ...(list.kind === "project" ? { projectId: list.projectId } : {}),
  });
}

function buildProjectContextFsAdapters(
  assembly: AdapterAssembly,
  projectId: string,
  userId: string,
): Map<ContextScheme, ContextSchemeAdapter> {
  const adapters = new Map<ContextScheme, ContextSchemeAdapter>();
  for (const scheme of UNOWNED_SOURCE_SCHEMES) {
    adapters.set(
      scheme,
      contextFsAdapter(
        assembly,
        {
          scheme,
          holder: { projectId },
        },
        scheme === "home" ? { kind: "account", userId } : { kind: "project", projectId },
      ),
    );
  }
  return adapters;
}

function buildWorkScopedContextFsAdapters(
  assembly: AdapterAssembly,
  workId: string,
  projectId: string,
  authority: SourceOwnerHandle,
): Map<ContextScheme, ContextSchemeAdapter> {
  const adapters = new Map<ContextScheme, ContextSchemeAdapter>();
  for (const scheme of WORK_SCOPED_CONTEXTFS_SCHEMES) {
    adapters.set(
      scheme,
      contextFsAdapter(
        assembly,
        {
          scheme,
          holder: { projectId, authority },
        },
        { kind: "work-scratch", projectId, workId },
        workId,
      ),
    );
  }
  return adapters;
}

type ContextPortBuildScope =
  | {
      kind: "project";
      lineage?: ScratchLineage;
      chat?: UploadsOwner;
      projectId: string;
      userId: string;
      workAuthorities: ReadonlyMap<WorkHandle, ResolvedWorkAuthority>;
    }
  | {
      kind: "work";
      authority: ResolvedWorkAuthority;
      projectId: string;
      userId: string;
      workAuthorities: ReadonlyMap<WorkHandle, ResolvedWorkAuthority>;
      thread?: ThreadContextView;
    };

function buildUnifiedContextPort(input: {
  scope: ContextPortBuildScope;
  links: ContextFSDeps["links"];
  storeResolvers: ContextStoreResolvers;
  documentSync: ContextFSDeps["documentSync"];
  documentCreation?: DocumentCreationAggregate;
  commandTransaction?: ContextCommandTransaction;
  treeLists: AdapterAssembly["treeLists"];
  db: Database;
  resolveDestinationFolder?: (folderId: string, view?: CopySourceView) => Promise<string | null>;
  copyCommands?: CopyCommands;
  copy?: Omit<ContextCopyCommandDeps, "ownerFate">;
}): ContextPort {
  const { scope, storeResolvers } = input;
  const assembly: AdapterAssembly = {
    storeResolvers,
    documentSync: input.documentSync,
    links: input.links,
    documentCreation: input.documentCreation,
    commandTransaction: input.commandTransaction,
    treeLists: input.treeLists,
    db: input.db,
    owner: { projectId: scope.projectId, userId: scope.userId },
    ...(scope.kind === "work" && scope.thread ? { thread: scope.thread } : {}),
  };
  const adapters = buildProjectContextFsAdapters(assembly, scope.projectId, scope.userId);

  const workAuthorities = scope.workAuthorities;
  if (scope.kind === "work" && scope.authority.workHandle !== null) {
    const primaryAdapters = buildWorkScopedContextFsAdapters(
      assembly,
      scope.authority.workId,
      scope.projectId,
      scope.authority,
    );
    for (const [scheme, adapter] of primaryAdapters) adapters.set(scheme, adapter);
  }

  const lineageSource = (lineage: ScratchLineage): ContextSourceBinding => ({
    adapter: contextFsAdapter(
      assembly,
      {
        scheme: "scratch",
        holder: {
          projectId: scope.projectId,
          authority: { kind: "lineage", rootThreadRef: lineage.rootThreadRef },
        },
      },
      { kind: "lineage-scratch", projectId: scope.projectId, rootThreadId: lineage.rootThreadId },
    ),
    authority: { kind: "lineage", rootThreadRef: lineage.rootThreadRef },
    scratchOwner: {
      kind: "lineage",
      projectId: scope.projectId,
      rootThreadId: lineage.rootThreadId,
    },
  });
  const chatSource = (owner: UploadsOwner): ContextSourceBinding => {
    const authority: SourceOwnerHandle = owner.chatRef
      ? { kind: "chat", chatRef: owner.chatRef }
      : { kind: "contextual" };
    return {
      adapter: createChatUploadsMount({
        db: input.db,
        projectId: scope.projectId,
        chatId: owner.chatId,
        threadId: assembly.thread?.threadId,
        documentSync: input.documentSync,
        links: input.links,
      }),
      authority,
    };
  };
  const sources = new Map<
    ContextScheme,
    ContextSourceBinding | (() => Promise<ContextSourceBinding | null>)
  >(
    [...adapters].map(([scheme, adapter]) => [
      scheme,
      {
        adapter,
        authority:
          (WORK_SCOPED_CONTEXTFS_SCHEMES as readonly string[]).includes(scheme) &&
          scope.kind === "work"
            ? scope.authority
            : { kind: "contextual" },
      },
    ]),
  );
  const ownLineageId =
    scope.kind === "work" && scope.thread?.scratchOwner?.scope === "lineage"
      ? scope.thread.scratchOwner.rootThreadId
      : scope.kind === "project"
        ? (scope.lineage?.rootThreadId ?? null)
        : null;
  if (ownLineageId)
    sources.set("scratch", async () => {
      const lineage = await storeResolvers.lineages.byId(scope.projectId, ownLineageId);
      return lineage ? lineageSource(lineage) : null;
    });
  const uploadsOwner = scope.kind === "work" ? scope.thread?.uploadsOwner : scope.chat;
  if (uploadsOwner) sources.set("uploads", chatSource(uploadsOwner));
  return createContextPortRouter({
    sources,
    spaceMounts: () => contextSpaceMounts(input.db, scope.projectId, scope.userId),
    resolveSpaceMount: async (alias) => {
      const mount = await resolveSpaceMount(input.db, scope.projectId, scope.userId, alias);
      if (!mount) return null;
      const { authority } = mount;
      return {
        authority,
        adapter: contextFsAdapter(
          assembly,
          {
            scheme: "space",
            holder: { projectId: mount.targetSpaceId, authority },
            mountedMode: mount.fileMount.mode === "draftable" ? "edit" : "read",
          },
          { kind: "project", projectId: mount.targetSpaceId },
        ),
      };
    },
    resolveChatSource: async (ref) => {
      const chat = await storeResolvers.chats.byRef(scope.projectId, ref);
      if (!chat) return { kind: "missing" };
      return chat.live
        ? { kind: "found", binding: chatSource({ chatId: chat.chatId, chatRef: chat.chatRef }) }
        : { kind: "unavailable" };
    },
    owners: storeResolvers.chatFiles && bindOwners(storeResolvers.chatFiles, scope.projectId),
    resolveLineageSource: async (ref) => {
      const lineage = await storeResolvers.lineages.rootForThreadRef(scope.projectId, ref);
      return lineage ? lineageSource(lineage) : null;
    },
    workAuthorities,
    primaryWorkAuthority: scope.kind === "work" ? scope.authority : undefined,
    resolveWorkAdapters: (targetAuthority) =>
      buildWorkScopedContextFsAdapters(
        assembly,
        targetAuthority.workId,
        scope.projectId,
        targetAuthority,
      ),
    resolveNoWorkId: async () =>
      scope.kind === "work" && scope.authority.workHandle === null
        ? scope.authority.workId
        : await storeResolvers.resolveNoWorkId(scope.projectId),
    commandTransaction: input.commandTransaction,
    resolveDestinationFolder: input.resolveDestinationFolder,
    ...(input.copyCommands ? { copyCommands: input.copyCommands } : {}),
    ...(input.copy
      ? {
          copy: {
            ...input.copy,
            ownerFate: (owner, draftId) =>
              readOwnerFate(input.db, {
                projectId: scope.projectId,
                owner,
                ...(draftId ? { draftId } : {}),
              }),
          },
        }
      : {}),
  });
}

function createProductionStoreResolvers(db: Database): ContextStoreResolvers {
  return {
    lineages: createDrizzleScratchLineages(db),
    chats: createDrizzleChatUploadsOwners(db),
    async resolveNoWorkId(projectId) {
      const workId = await findNoWorkId(db, projectId);
      if (!workId) throw new Error(`No Work missing for project ${projectId}`);
      return workId;
    },
  };
}

export function createProductionUnifiedContextPortFactory(options: {
  topPrimaryChats: TopPrimaryChatResolver;
  links: ContextFSDeps["links"];
  db: Database;
  documentSync: ContextFSDeps["documentSync"] & DocumentCreationAggregate;
  treeLists: Pick<TreeListStore, "submit" | "read">;
  drafts: Drafts;
  copy?: Omit<ContextCopyCommandDeps, "ownerFate">;
  /**
   * Resolves and checks the draft under the project key
   * and touches the Work's projection after it (§13.2, S3).
   */
  pendingDraft: {
    mutate<T>(
      set: { projects: readonly string[]; drafts: readonly DraftId[] },
      operation: () => Promise<T>,
    ): Promise<T>;
  };
}): UnifiedContextPortFactory {
  const { topPrimaryChats } = options;
  const storeResolvers = createProductionStoreResolvers(options.db);
  const chatFiles = createDrizzleOwnerLookup(options.db, {
    chats: storeResolvers.chats,
    lineages: storeResolvers.lineages,
  });
  storeResolvers.chatFiles = chatFiles;

  function commandTransaction(projectId: string, userId: string): ContextCommandTransaction {
    return {
      run: (operation, scopes = [], commandOptions = {}) => {
        const draftWrite = commandOptions.draft;
        const writeKeys = {
          projects: [
            ...(draftWrite || scopes.some(({ scheme }) => scheme !== "home") ? [projectId] : []),
            ...scopes.flatMap((scope) => (scope.projectId ? [scope.projectId] : [])),
          ],
          accounts: scopes.some(({ scheme }) => scheme === "home") ? [userId] : [],
        };
        return runInDrizzleTransaction(
          options.db,
          { label: "context.command", writeKeys, retryMissingWriteKeys: true },
          async () => {
            const command: ContextCommandContext = { draft: null };
            await confirmScopedEdits();
            if (draftWrite) {
              command.draft = await options.drafts.resolveForWrite(
                draftWrite.owner,
                draftWrite.draftId,
              );
            }
            const draft = command.draft;
            return draft
              ? options.pendingDraft.mutate({ projects: [projectId], drafts: [draft.id] }, () =>
                  operation(command),
                )
              : operation(command);
          },
        );
      },
    };
  }

  return {
    lineages: storeResolvers.lineages,
    chats: storeResolvers.chats,
    topPrimaryChats,
    chatFiles,
    resolveSpaceMount: (spaceId, userId, alias) =>
      resolveSpaceMount(options.db, spaceId, userId, alias),
    forProject(projectId, userId, workAuthorities, lineage, chat) {
      return buildUnifiedContextPort({
        scope: { kind: "project", projectId, userId, workAuthorities, lineage, chat },
        storeResolvers,
        documentSync: options.documentSync,
        links: options.links,
        documentCreation: options.documentSync,
        resolveDestinationFolder: async (id, view) =>
          resolveHeldFolderUri(
            options.db,
            projectId,
            userId,
            id,
            view?.kind === "draft" ? { kind: "draft" as const, draftId: view.draft } : undefined,
          ),
        copyCommands: createCopyCommands(options.db, { userId, projectId }),
        commandTransaction: commandTransaction(projectId, userId),
        treeLists: options.treeLists,
        db: options.db,
        ...(options.copy ? { copy: options.copy } : {}),
      });
    },
    forWork(authority, projectId, userId, workAuthorities, thread) {
      return buildUnifiedContextPort({
        scope: { kind: "work", authority, projectId, userId, workAuthorities, thread },
        storeResolvers,
        documentSync: options.documentSync,
        links: options.links,
        documentCreation: options.documentSync,
        resolveDestinationFolder: async (id, view) =>
          resolveHeldFolderUri(
            options.db,
            projectId,
            userId,
            id,
            view?.kind === "draft" ? { kind: "draft" as const, draftId: view.draft } : undefined,
          ),
        copyCommands: createCopyCommands(options.db, { userId, projectId }),
        commandTransaction: commandTransaction(projectId, userId),
        treeLists: options.treeLists,
        db: options.db,
        ...(options.copy ? { copy: options.copy } : {}),
      });
    },
  };
}
