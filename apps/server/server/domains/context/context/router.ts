import type { ScratchOwnerId } from "@meridian/contracts";
import {
  type Address,
  formatAddress,
  parseToolAddress,
  visibleMountedPath,
} from "@meridian/contracts/address";
import { validateContextEntryPath } from "@meridian/contracts/context-entry-validation";
import {
  documentFilenameAt,
  entrySegment,
  type FileArrival,
  type ParsedDocumentFilename,
  readSegment,
  renderFilename,
  type SourceOwnerHandle,
  sourceAddress,
  sourceMount,
  sourcePathOf,
  splitExtension,
} from "@meridian/contracts/protocol";
import type { ResolvedWorkAuthority, WorkHandle } from "@meridian/contracts/works";
import { Err, Ok, type Result } from "../../../shared/result.js";
import type { ContextCopyCommandDeps } from "../copy/copy-command.js";
import { createContextCopyPort } from "../copy/copy-port.js";
import { type ProjectOwners, unknownWorkMessage } from "../owner-lookup.js";
import type { AdapterFault, ContextSchemeAdapter, Landed } from "../ports/context-adapter.js";
import type { ContextCommandTransaction } from "../ports/context-command-transaction.js";
import type {
  ContextCreateTrackedDocumentResult,
  ContextEnsureTrackedDocumentResult,
  ContextError,
  ContextListing,
  ContextListOptions,
  ContextOverwriteOptions,
  ContextPort,
  ContextReadResult,
  ContextScheme,
  ContextWriteBinaryOptions,
  ContextWriteOptions,
  ContextWriteResult,
  CopySourceView,
  FileRef,
  GrepFile,
  GrepQuery,
  GrepResult,
  WriteProvenance,
} from "../ports/context-port.js";
import { invalidEntryError } from "./invalid-entry-error.js";
import { joinPath } from "./paths.js";
import { callAdapter, toFileEntry, toFileRef, toGrepFile } from "./router-adapter-results.js";
import { invalidAddress, ownerPathHint } from "./uri.js";

export interface ContextSourceBinding {
  adapter: ContextSchemeAdapter;
  authority: SourceOwnerHandle;
  scratchOwner?: ScratchOwnerId;
}

export interface ContextPortRouterDeps {
  spaceMounts?: () => Promise<
    readonly { alias: string; targetName: string; mode: "read" | "edit" }[]
  >;
  resolveSpaceMount?: (alias: string) => Promise<ContextSourceBinding | null>;
  resolveDestinationFolder?: (folderId: string, view?: CopySourceView) => Promise<string | null>;
  resolveChatSource?: (
    ref: string,
  ) => Promise<
    { kind: "found"; binding: ContextSourceBinding } | { kind: "unavailable" } | { kind: "missing" }
  >;
  owners?: ProjectOwners;
  resolveLineageSource?: (ref: string) => Promise<ContextSourceBinding | null>;
  copyCommands?: import("../copy/copy-commands.js").CopyCommands;
  copy?: ContextCopyCommandDeps;
  sources: ReadonlyMap<
    ContextScheme,
    ContextSourceBinding | (() => Promise<ContextSourceBinding | null>)
  >;
  workAuthorities: ReadonlyMap<WorkHandle, ResolvedWorkAuthority>;
  primaryWorkAuthority?: ResolvedWorkAuthority;
  resolveWorkAdapters?: (
    authority: ResolvedWorkAuthority,
  ) => ReadonlyMap<ContextScheme, ContextSchemeAdapter>;
  resolveNoWorkId?: () => Promise<string | null>;
  commandTransaction?: ContextCommandTransaction;
}

interface Dispatch {
  adapter: ContextSchemeAdapter;
  scheme: ContextScheme;
  authority: SourceOwnerHandle;
  workScopeId: string | null;
  scratchOwner?: ScratchOwnerId;
  path: string;
  canonical: string;
}

interface MutationDispatch extends Dispatch {
  requireCreation: () => Result<void, ContextError>;
}

type IdentityDestination = {
  folderId: string;
  createFolders?: readonly string[];
};

function mutationDispatch(dispatch: Dispatch, origin?: WriteProvenance): MutationDispatch {
  const { adapter, authority, canonical } = dispatch;
  const actorCanCreate =
    !("kind" in authority && authority.kind === "lineage") || origin?.type === "agent";
  return {
    ...dispatch,
    requireCreation() {
      if (!adapter.capabilities.writable || !actorCanCreate)
        return Err({ code: "permission_denied", uri: canonical });
      return Ok(undefined);
    },
  };
}

type SourceLocation = {
  scheme: ContextScheme;
  authority: SourceOwnerHandle;
  workScopeId: string | null;
  adapter: ContextSchemeAdapter;
};

function uriFor(scheme: ContextScheme, path: string, authority: SourceOwnerHandle): string {
  return sourceAddress(scheme, path, authority).normalized;
}

export function createContextPortRouter(deps: ContextPortRouterDeps): ContextPort {
  const { sources } = deps;
  async function sourceLocations(): Promise<SourceLocation[]> {
    const locations: SourceLocation[] = [];
    const locationKeys = new Set<string>();
    const addLocation = (
      scheme: ContextScheme,
      authority: SourceOwnerHandle,
      workScopeId: string | null,
      candidate: ContextSchemeAdapter,
    ) => {
      const key = uriFor(scheme, "", authority);
      if (locationKeys.has(key)) return;
      locationKeys.add(key);
      locations.push({ scheme, authority, workScopeId, adapter: candidate });
    };
    const mounts = (await deps.spaceMounts?.()) ?? [];
    const mounted = await Promise.all(mounts.map(({ alias }) => deps.resolveSpaceMount?.(alias)));
    const noWorkId = await deps.resolveNoWorkId?.();
    for (const [scheme, { adapter: candidate, authority }] of await contextualSources()) {
      addLocation(
        scheme,
        authority,
        scheme === "scratch" && !("kind" in authority && authority.kind === "lineage")
          ? (deps.primaryWorkAuthority?.workId ?? noWorkId ?? null)
          : null,
        candidate,
      );
    }
    for (const authority of deps.workAuthorities.values()) {
      for (const [scheme, candidate] of deps.resolveWorkAdapters?.(authority) ?? []) {
        addLocation(scheme, authority, authority.workId, candidate);
      }
    }
    for (const binding of mounted)
      if (binding) addLocation("space", binding.authority, null, binding.adapter);
    return locations;
  }

  async function locateDocument(
    documentId: string,
  ): Promise<Result<{ location: SourceLocation; path: string } | null, ContextError>> {
    for (const location of await sourceLocations()) {
      const locationUri = uriFor(location.scheme, "", location.authority);
      const found = await callAdapter(locationUri, () =>
        location.adapter.locateDocument(documentId),
      );
      if (!found.ok) return found;
      if (found.value) return Ok({ location, path: found.value.path });
    }
    return Ok(null);
  }

  async function contextualSources() {
    const bindings = new Map<ContextScheme, ContextSourceBinding>();
    for (const [scheme, source] of sources) {
      const binding = typeof source === "function" ? await source() : source;
      if (binding) bindings.set(scheme, binding);
    }
    return bindings;
  }
  async function resolve(
    uri: string,
    address = parseToolAddress(uri),
  ): Promise<Result<Dispatch, ContextError>> {
    const mounted = address?.mount.kind === "mount" ? address.mount : null;
    const source =
      mounted && address
        ? { scheme: "space" as const, path: address.path }
        : address && sourcePathOf(address);
    if (!address || !source) return Err(invalidAddress(uri, address));
    if (
      address.mount.kind === "space" &&
      /^\.meridian\/(?:works|chats)\/[^/]+\/(?:scratch|uploads)(?:\/|$)/.test(address.path)
    )
      return Err(invalidAddress(uri, address));
    const { scheme, path } = source;
    const { mount } = address;
    let binding: ContextSourceBinding | null | undefined;
    let workScopeId: string | null = null;
    let missing: string | undefined;
    if (mounted) {
      if (visibleMountedPath(path)) binding = await deps.resolveSpaceMount?.(mounted.alias);
    } else if (mount.kind === "uploads" && mount.chatRef) {
      const chat = await deps.resolveChatSource?.(mount.chatRef);
      if (chat?.kind === "found") binding = chat.binding;
      else
        missing =
          chat?.kind === "unavailable"
            ? `The uploads of chat ${mount.chatRef} are unavailable because that chat is in the trash.`
            : `This project has no chat ${mount.chatRef}.`;
    } else if (mount.kind === "scratch" && mount.owner) {
      const { owner } = mount;
      if (owner.kind === "work") {
        const authority = deps.workAuthorities.get(owner.workHandle);
        if (authority) {
          const adapter = deps.resolveWorkAdapters
            ? deps.resolveWorkAdapters(authority).get("scratch")
            : (await contextualSources()).get("scratch")?.adapter;
          if (adapter)
            binding = {
              adapter,
              authority,
              scratchOwner: { kind: "work", workId: authority.workId },
            };
          workScopeId = authority.workId;
        } else {
          missing = deps.owners
            ? await deps.owners.unknownWork(owner.workHandle)
            : unknownWorkMessage(owner.workHandle);
        }
      } else {
        binding = await deps.resolveLineageSource?.(owner.chatRef);
        missing = `This project has no chat scratch at ${owner.chatRef}.`;
      }
    } else {
      const own = sources.get(scheme);
      binding = typeof own === "function" ? await own() : own;
      if (mount.kind === "scratch" && binding?.scratchOwner?.kind !== "lineage") {
        workScopeId = deps.primaryWorkAuthority?.workId ?? (await deps.resolveNoWorkId?.()) ?? null;
      }
    }
    if (!binding) {
      const hint =
        mount.kind === "uploads"
          ? "chats"
          : mount.kind === "scratch"
            ? mount.owner?.kind === "work"
              ? "works"
              : "chats"
            : null;
      return Err({
        code: "not_found",
        uri: address.normalized,
        message: `${missing ?? "No source at this path."}${hint ? ` ${ownerPathHint(hint)}` : ""}`,
      });
    }
    const { adapter, authority, scratchOwner } = binding;
    return Ok({
      adapter,
      scheme,
      authority,
      workScopeId,
      path,
      ...(scratchOwner ? { scratchOwner } : {}),
      canonical: uriFor(scheme, path, authority),
    });
  }

  async function syntheticEntries(address: Address): Promise<ContextListing["entries"] | null> {
    if (address.mount.kind === "mount" && !address.mount.alias) {
      return ((await deps.spaceMounts?.()) ?? []).map(({ alias, targetName, mode }) => ({
        kind: "directory" as const,
        uri: formatAddress({ mount: { kind: "mount", alias }, path: "" }),
        title: targetName,
        readonly: mode === "read",
      }));
    }
    if (address.mount.kind !== "space") return null;
    const paths = (items: string[]) =>
      items.map((path) => ({
        kind: "directory" as const,
        uri: formatAddress({ mount: { kind: "space" }, path }),
        readonly: false,
      }));
    switch (address.path) {
      case ".meridian":
        return [
          {
            kind: "directory",
            uri: uriFor("scratch", "", { kind: "contextual" }),
            readonly: false,
          },
          {
            kind: "directory",
            uri: uriFor("uploads", "", { kind: "contextual" }),
            readonly: false,
          },
          ...paths([".meridian/works", ".meridian/chats"]),
        ];
      case ".meridian/works":
      case ".meridian/chats": {
        const rows = await (address.path.endsWith("/works")
          ? deps.owners?.workOwners()
          : deps.owners?.chatOwners());
        return (rows ?? []).map(({ uri, label }) => ({
          kind: "directory",
          uri,
          title: label,
          readonly: false,
        }));
      }
      default:
        return null;
    }
  }

  async function resolveMutation(
    uri: string,
    origin?: WriteProvenance,
  ): Promise<Result<MutationDispatch, ContextError>> {
    const resolved = await resolve(uri);
    if (!resolved.ok) return resolved;
    const validation = validateContextEntryPath(resolved.value.path, { allowRoot: true });
    if (validation.ok) return Ok(mutationDispatch(resolved.value, origin));
    return Err(invalidEntryError(resolved.value.canonical, validation));
  }

  async function resolveIdentityDestination(
    parent: IdentityDestination,
    options: {
      authorize?: (uri: string) => Promise<boolean>;
      origin?: WriteProvenance;
      view?: CopySourceView;
    } = {},
  ): Promise<Result<MutationDispatch, ContextError>> {
    const folderUri = await deps.resolveDestinationFolder?.(parent.folderId, options.view);
    if (!folderUri) return Err({ code: "destination_missing", uri: parent.folderId });
    const dirUri = joinPath(folderUri, ...(parent.createFolders ?? []));
    const resolved = await resolveMutation(dirUri, options.origin);
    if (!resolved.ok) return Err({ code: "destination_missing", uri: dirUri });
    if (options.authorize && !(await options.authorize(resolved.value.canonical))) {
      return Err({ code: "permission_denied", uri: resolved.value.canonical });
    }
    return resolved;
  }

  function withFilename<T extends Dispatch, P extends { name: string; extension: string }>(
    dispatch: T,
    parts: P,
  ): T & { filename: P } {
    const segments = dispatch.path.split("/");
    const { suffix } = readSegment(segments.at(-1) ?? "");
    const path = [
      ...segments.slice(0, -1),
      entrySegment(renderFilename(parts.name, parts.extension), suffix),
    ].join("/");
    return {
      ...dispatch,
      filename: parts,
      path,
      canonical: uriFor(dispatch.scheme, path, dispatch.authority),
    };
  }

  function fileDispatch<T extends Dispatch>(
    dispatch: T,
    arrival?: FileArrival,
  ): Result<T & { filename: ParsedDocumentFilename }, ContextError> {
    const parsed = documentFilenameAt(
      sourceAddress(dispatch.scheme, dispatch.path),
      arrival ? { arrival } : {},
    );
    return parsed.ok
      ? Ok(withFilename(dispatch, parsed.value))
      : Err({ ...parsed.error, uri: dispatch.canonical });
  }

  function binaryDispatch<T extends Dispatch>(
    dispatch: T,
    binary: ContextWriteBinaryOptions,
  ): Result<T & { filename: { name: string; extension: string } }, ContextError> {
    let parts: { name: string; extension: string } | undefined = binary.filename;
    if (!parts) {
      const leaf = readSegment(dispatch.path.slice(dispatch.path.lastIndexOf("/") + 1)).name.trim();
      if (!leaf || leaf === "." || leaf === "..") {
        return Err({
          code: "invalid_name",
          message: "A document name must have a nonempty stem",
          uri: dispatch.canonical,
        });
      }
      parts = splitExtension(leaf);
    }
    return Ok(withFilename(dispatch, parts));
  }

  function landedAt<T extends { path: string }>(
    dispatch: Dispatch,
    landed: T,
  ): Omit<T, "path"> & { uri: string } {
    const { path, ...rest } = landed;
    return { ...rest, uri: uriFor(dispatch.scheme, path, dispatch.authority) };
  }

  async function createDocument(
    uri: string,
    options: ContextWriteOptions | undefined,
    create: (
      adapter: ContextSchemeAdapter,
      path: string,
    ) => Promise<Result<Landed<ContextCreateTrackedDocumentResult>, AdapterFault>>,
  ): Promise<Result<ContextCreateTrackedDocumentResult, ContextError>> {
    const resolved = await resolveMutation(uri, options?.origin);
    if (!resolved.ok) return resolved;
    const r = fileDispatch(resolved.value);
    if (!r.ok) return r;
    const permission = r.value.requireCreation();
    if (!permission.ok) return permission;
    const { adapter, path, canonical } = r.value;
    const created = await callAdapter(canonical, () => create(adapter, path));
    return created.ok ? Ok(landedAt(r.value, created.value)) : created;
  }

  return {
    async resolveFolderUri(
      folderId: string,
      view?: CopySourceView,
    ): Promise<Result<{ uri: string }, ContextError>> {
      const uri = await deps.resolveDestinationFolder?.(folderId, view);
      return uri ? Ok({ uri }) : Err({ code: "destination_missing", uri: folderId });
    },

    ...createContextCopyPort({
      copy: deps.copy,
      commands: deps.copyCommands,
      commandTransaction: deps.commandTransaction,
      resolveIdentityDestination,
      resolve,
    }),

    async stat(uri: string): Promise<Result<FileRef, ContextError>> {
      const resolved = await resolve(uri);
      if (!resolved.ok) return resolved;
      const dispatch =
        resolved.value.scheme === "uploads" ? resolved : fileDispatch(resolved.value);
      if (!dispatch.ok) return dispatch;
      const { adapter, scheme, authority, canonical, path } = dispatch.value;
      const result = await callAdapter(canonical, () => adapter.stat(path));
      if (!result.ok) return result;
      if (result.value === null) return Err({ code: "not_found", uri: canonical });
      return Ok(toFileRef(scheme, authority, result.value, !adapter.capabilities.writable));
    },

    async read(uri: string): Promise<Result<ContextReadResult, ContextError>> {
      const resolved = await resolve(uri);
      if (!resolved.ok) return resolved;
      const dispatch =
        resolved.value.scheme === "uploads" ? resolved : fileDispatch(resolved.value);
      if (!dispatch.ok) return dispatch;
      const { adapter, scheme, authority, canonical, path } = dispatch.value;
      const result = await callAdapter(canonical, () => adapter.read(path));
      if (!result.ok) return result;
      if (result.value === null) return Err({ code: "not_found", uri: canonical });
      const placed =
        scheme === "uploads" && result.value.documentId
          ? await adapter.locateDocument(result.value.documentId)
          : null;
      return Ok({
        ...result.value,
        uri: placed?.ok && placed.value ? uriFor(scheme, placed.value.path, authority) : canonical,
      });
    },

    async write(
      uri: string,
      content: string,
      options?: ContextOverwriteOptions,
    ): Promise<Result<ContextWriteResult, ContextError>> {
      const resolved = await resolveMutation(uri, options?.origin);
      if (!resolved.ok) return resolved;
      const r = fileDispatch(resolved.value);
      if (!r.ok) return r;
      const { adapter, path, canonical } = r.value;
      if (!adapter.capabilities.writable) {
        return Err({ code: "permission_denied", uri: canonical });
      }
      const result = await callAdapter(canonical, () => adapter.write(path, content, options));
      if (!result.ok) return result;
      const { path: landed, ...value } = result.value;
      return Ok(landed === null ? value : landedAt(r.value, { ...value, path: landed }));
    },

    async ensureTrackedDocument(
      uri: string,
      options?: import("../ports/context-adapter.js").ContextEnsureTrackedPortOptions,
    ): Promise<Result<ContextEnsureTrackedDocumentResult, ContextError>> {
      const resolved = await resolveMutation(uri, options?.origin);
      if (!resolved.ok) return resolved;
      const r = fileDispatch(resolved.value, options?.arrival);
      if (!r.ok) return r;
      const { adapter, path, canonical } = r.value;
      const creation = r.value.requireCreation();
      if (!creation.ok) return creation;
      const { recordCreate, ...rest } = options ?? {};
      const ensured = await callAdapter(canonical, () =>
        adapter.ensureTrackedDocument(path, {
          ...rest,
          parsedFilename: r.value.filename,
          ...(recordCreate
            ? { recordCreate: (created) => recordCreate(landedAt(r.value, created)) }
            : {}),
        }),
      );
      return ensured.ok ? Ok(landedAt(r.value, ensured.value)) : ensured;
    },

    createTrackedDocument: (uri, markdown, options) =>
      createDocument(uri, options, (adapter, path) =>
        adapter.createTrackedDocument(path, markdown, options),
      ),

    async locate(documentId) {
      const located = await locateDocument(documentId);
      if (!located.ok) return located;
      if (!located.value) return Ok(null);
      const { location, path } = located.value;
      return Ok({ documentId, uri: uriFor(location.scheme, path, location.authority) });
    },

    async writeBinary(uri, options) {
      const resolved = await resolveMutation(uri, options?.origin);
      if (!resolved.ok) return resolved;
      const r = binaryDispatch(resolved.value, options);
      if (!r.ok) return r;
      const { adapter, path, canonical } = r.value;
      const creation = r.value.requireCreation();
      if (!creation.ok) return creation;
      const { recordWrite, ...rest } = options;
      const result = await callAdapter(canonical, () =>
        adapter.writeBinary(path, {
          ...rest,
          filename: r.value.filename,
          ...(recordWrite
            ? { recordWrite: (written) => recordWrite(landedAt(r.value, written)) }
            : {}),
        }),
      );
      return result.ok ? Ok(landedAt(r.value, result.value)) : result;
    },

    async treeCommand(area, input) {
      const r = await resolve(area);
      if (!r.ok) return r;
      const { adapter, canonical } = r.value;
      if (!adapter.capabilities.writable || !adapter.tree)
        return Err({ code: "permission_denied", uri: canonical });
      const tree = adapter.tree;
      return callAdapter(canonical, () => tree.command(input));
    },

    async readTree(area, input) {
      const r = await resolve(area);
      if (!r.ok) return r;
      const { adapter, canonical } = r.value;
      if (!adapter.tree) return Err({ code: "permission_denied", uri: canonical });
      const tree = adapter.tree;
      return callAdapter(canonical, () => tree.read(input));
    },

    async listFiles(area) {
      const r = await resolve(area);
      if (!r.ok) return r;
      const { adapter, scheme, authority, canonical } = r.value;
      const listFiles = adapter.listFiles?.bind(adapter);
      if (!listFiles) return Err({ code: "permission_denied", uri: canonical });
      const listed = await callAdapter(canonical, listFiles);
      if (!listed.ok) return listed;
      const readonly = !adapter.capabilities.writable;
      return Ok(listed.value.map((ref) => toFileRef(scheme, authority, ref, readonly)));
    },

    async list(
      uri?: string,
      options?: ContextListOptions,
    ): Promise<Result<ContextListing, ContextError>> {
      uri ??= ".";
      const listed = parseToolAddress(uri);
      const entries = listed && (await syntheticEntries(listed));
      if (entries && listed && listed.path !== ".meridian")
        return Ok({ uri: listed.normalized, entries });
      const r = await resolve(uri);
      if (!r.ok) return r;
      const { adapter, scheme, authority, path, canonical } = r.value;

      const result = await callAdapter(canonical, () => adapter.list(path, options));
      if (!result.ok)
        return entries && result.error.code === "not_found"
          ? Ok({ uri: canonical, entries })
          : result;

      const readonly = !adapter.capabilities.writable;
      const files = result.value.map((entry) => toFileEntry(scheme, authority, entry, readonly));
      if (scheme === "home" && !path) {
        const folders = files.filter(
          (entry) => entry.kind === "directory" && !visibleMountedPath(entry.uri.slice(2)),
        );
        const agents = "~/.mars";
        if (!folders.some((entry) => entry.uri === agents))
          folders.push({ kind: "directory", uri: agents, readonly });
        return Ok({
          uri: canonical,
          entries: [...folders, { kind: "directory", uri: "~/spaces", readonly: false }],
        });
      }
      return Ok({
        uri: canonical,
        entries: [...files, ...(entries ?? [])],
      });
    },

    async grep(query: GrepQuery): Promise<Result<GrepResult, ContextError>> {
      const { path: scope, ...search } = query;
      const address = scope ? parseToolAddress(scope) : null;
      const spaceRoot = address?.mount.kind === "space" && address.path === "";
      if (scope && !spaceRoot) {
        const r = await resolve(scope, address);
        if (!r.ok) return r;
        const { adapter, scheme, authority, path, canonical } = r.value;
        if (!adapter.capabilities.searchable) return Ok({ files: [], totalFiles: 0, exact: true });
        const result = await callAdapter(canonical, () => adapter.grep({ ...search, path }));
        if (!result.ok) return result;
        const { files, ...rest } = result.value;
        return Ok({ files: files.map((file) => toGrepFile(scheme, authority, file)), ...rest });
      }

      const found: GrepFile[] = [];
      let totalFiles = 0;
      let exact = true;
      let stopped = false;
      for (const [scheme, { adapter, authority }] of await contextualSources()) {
        if (!adapter.capabilities.searchable) continue;
        if (spaceRoot && sourceMount(scheme).kind !== "space") continue;
        const result = await callAdapter(sourceAddress(scheme, "").normalized, () =>
          adapter.grep({ ...search, headLimit: search.headLimit - found.length }),
        );
        if (!result.ok) continue;
        for (const file of result.value.files) found.push(toGrepFile(scheme, authority, file));
        totalFiles += result.value.totalFiles;
        exact &&= result.value.exact;
        stopped ||= result.value.stopped === true;
      }
      return Ok({ files: found, totalFiles, exact, ...(stopped ? { stopped } : {}) });
    },
  };
}
