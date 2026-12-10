import type { WorkHandle } from "@meridian/contracts";
import { matchDocumentPath } from "@meridian/contracts";
import {
  type Address,
  hiddenEntry,
  parseToolAddress,
  resolveHref,
  sameMount,
  searchableProsePath,
  UNFILED_ROOT,
} from "@meridian/contracts/address";
import {
  type ProjectContextTreeScheme,
  parseDocumentFilename,
  readSegment,
  renderFilename,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import type { TreeDirectory, TreeFile } from "@/core/project-tree/tree-view";
import {
  folderReferenceForEntry,
  locationOf,
  normalizeReferenceName,
  type ReferenceKind,
  type ReferenceNavigationAction,
  type ReferenceRow,
  type ReferenceSourceView,
  type ReferenceTerminalRow,
  rankReferenceRows,
  referenceRowForFile,
  referenceRowForFolder,
  referenceUriForAuthority,
} from "./reference-policy";
import {
  createSuggestionDriverCore,
  type SuggestionDriver,
  type SuggestionTriggerRange,
} from "./suggestion-driver";
import type {
  InternalSuggestionGeneration,
  InternalSuggestionSession,
  SuggestionChoiceAction,
} from "./suggestion-menu-store";

export type ReferenceCatalogPort = {
  subscribe: (listener: () => void) => () => void;
  status: (sourceId: string) => "loading" | "ready" | "error";
  read: (sourceId: string) => ReferenceSourceView | null;
  /** Each note's current aliases, by document id; a refresh notifies subscribers when it lands. */
  aliases: () => ReadonlyMap<string, readonly string[]>;
  refreshAliases: () => void;
  /** Documents opened lately in this Space, most recent first, without the one being edited. */
  recent: () => readonly string[];
};

export type ReferenceWork = { sourceId: string; name: string; handle: WorkHandle };

export type ReferenceBrowserMeta = {
  kind: "root" | "drilled";
  generation: number;
  triggerRange: { from: number; to: number };
  completedPrefix: string;
  incomplete: boolean;
  loadFailed: boolean;
  containerLabel: string | null;
  containerScheme: ProjectContextTreeScheme | null;
  /** Every row is in one folder: the writer opened it or typed its path. */
  inFolder: boolean;
  canBacktrack: boolean;
};

export type LinkAheadRow = {
  kind: "link-ahead";
  rowId: "link-ahead";
  label: string;
  uri: string;
};

export type ReferenceMenuRow = ReferenceRow | LinkAheadRow;

export type ReferenceBrowserState =
  | { kind: "closed" }
  | (ReferenceBrowserMeta & {
      kind: "root";
      query: string;
      warmSources: readonly string[];
      rows: readonly ReferenceMenuRow[];
    })
  | (ReferenceBrowserMeta & {
      kind: "drilled";
      query: string;
      activeSource: string;
      containerId?: string;
      rows: readonly ReferenceMenuRow[];
    });

export type ReferenceBrowserOpenContext = Readonly<{
  warmSources: readonly string[];
  works: readonly ReferenceWork[];
  referenceKinds?: readonly ReferenceKind[];
}>;
export type ReferenceBrowserController = SuggestionDriver<
  never,
  ReferenceMenuRow,
  ReferenceBrowserMeta
> & {
  refresh: () => boolean;
  state: () => ReferenceBrowserState;
};
export type ReferenceBrowserOptions = {
  catalog: ReferenceCatalogPort;
  openContext: () => ReferenceBrowserOpenContext | null;
  label: () => string;
  onSelect: (input: { row: ReferenceTerminalRow; triggerRange: SuggestionTriggerRange }) => void;
  onCompleteSegment: (input: { prefix: string; triggerRange: SuggestionTriggerRange }) => void;
  linkAhead?: (name: string) => { uri: string } | null;
  onLinkAhead?: (input: { row: LinkAheadRow; triggerRange: SuggestionTriggerRange }) => void;
};

type RootLocation = {
  kind: "root";
  warmSources: readonly string[];
  works: readonly ReferenceWork[];
};

type DrilledLocation = {
  kind: "drilled";
  activeSource: string;
  containerId?: string;
  label?: string;
};

type Location = RootLocation | DrilledLocation;

export function createReferenceBrowserController(
  options: ReferenceBrowserOptions,
): ReferenceBrowserController {
  const { menu, lifecycle } = createSuggestionDriverCore<ReferenceMenuRow, ReferenceBrowserMeta>();
  let identity: InternalSuggestionGeneration | null = null;
  let location: Location | null = null;
  let history: Location[] = [];
  let query = "";
  let triggerRange = { from: 0, to: 0 };
  let completedPrefix = "";
  let rows: readonly ReferenceMenuRow[] = [];
  let incomplete = false;
  let loadFailed = false;
  let queriedContainer: Extract<ReferenceRow, { kind: "source" | "folder" }> | null = null;
  let triggerPrefix = "";
  let settled = false;
  let awaitingSegmentEcho = false;
  let unsubscribe: (() => void) | null = null;
  let containerScheme: ProjectContextTreeScheme | null = null;
  let hasSearch = false;
  const typedQuery = () => (query.startsWith("@") ? query.slice(1) : query);
  // The picker completes raw tree names, not escaped Markdown destinations.
  const explicitUri = () => resolveHref(typedQuery().replace(/[%?#]/g, encodeURIComponent), null);
  let referenceKinds: readonly ReferenceKind[] | undefined;

  const meta = (): ReferenceBrowserMeta => ({
    kind: location?.kind === "drilled" ? "drilled" : "root",
    generation: identity?.generation ?? 0,
    triggerRange,
    completedPrefix,
    incomplete,
    loadFailed,
    containerLabel: hasSearch
      ? null
      : (queriedContainer?.label ??
        (location?.kind === "drilled" ? (location.label ?? null) : null)),
    containerScheme: hasSearch ? null : containerScheme,
    inFolder: location?.kind === "drilled" || queriedContainer !== null,
    canBacktrack: explicitUri() !== null || location?.kind === "drilled",
  });

  const session = (): InternalSuggestionSession<ReferenceMenuRow, ReferenceBrowserMeta> => ({
    items: rows,
    keepOpenWhenEmpty: true,
    rowId: (row) => row.rowId,
    defaultActive: (row) => row.kind !== "link-ahead",
    query,
    anchorRect,
    label: options.label(),
    meta: meta(),
    choose: chooseRow,
    backtrack,
    dismiss,
  });

  const project = (): readonly ReferenceMenuRow[] => {
    if (!location) return [];
    const root = location.kind === "root" ? location : history[0];
    const rootLocation = root?.kind === "root" ? root : null;
    const sourceIds = rootLocation ? [...rootLocation.warmSources] : [];
    const works = rootLocation?.works ?? [];
    if (location.kind === "drilled" && !sourceIds.includes(location.activeSource))
      sourceIds.push(location.activeSource);
    const parsed = explicitUri();
    const addressQuery = parsed?.normalized ?? "";
    const prefixQuery =
      typedQuery().endsWith("/") && !addressQuery.endsWith("/") ? `${addressQuery}/` : addressQuery;
    const allRows = parsed ? rootRows(sourceIds, works, options.catalog, referenceKinds, true) : [];
    queriedContainer =
      allRows
        .filter(
          (row): row is Extract<ReferenceRow, { kind: "source" | "folder" }> =>
            (row.kind === "source" || row.kind === "folder") &&
            prefixQuery.startsWith(row.action.prefix),
        )
        .sort((a, b) => b.action.prefix.length - a.action.prefix.length)[0] ?? null;
    const at = parsed && sourcePathOf(parsed);
    containerScheme = at?.path === "" ? at.scheme : null;
    const namespaceSource = parsed
      ? namespaceSourceOf(parsed, sourceIds, works, options.catalog)
      : undefined;
    const targetSource =
      queriedContainer?.action.sourceId ??
      namespaceSource ??
      (location.kind === "drilled" ? location.activeSource : undefined);
    if (targetSource) {
      incomplete = options.catalog.status(targetSource) === "loading";
      loadFailed = options.catalog.status(targetSource) === "error" || loadFailed;
      if (loadFailed) incomplete = false;
    } else {
      incomplete = sourceIds.some((id) => options.catalog.status(id) === "loading");
      loadFailed = sourceIds.some((id) => options.catalog.status(id) === "error");
    }
    const candidates = queriedContainer
      ? drilledRows(
          {
            kind: "drilled",
            activeSource: queriedContainer.action.sourceId,
            containerId: queriedContainer.action.containerId,
          },
          options.catalog,
          referenceKinds,
        )
      : namespaceSource
        ? []
        : location.kind === "root"
          ? rootRows(location.warmSources, location.works, options.catalog, referenceKinds)
          : drilledRows(location, options.catalog, referenceKinds);
    const search = queriedContainer
      ? prefixQuery.slice(queriedContainer.action.prefix.length)
      : query;
    hasSearch = search.length > 0 && at?.path !== "";
    const ranked = rankReferenceRows(candidates, search, {
      kinds: referenceKinds,
      aliases: options.catalog.aliases(),
      recentDocumentIds: options.catalog.recent(),
    });
    const ahead =
      options.linkAhead && location.kind === "root" && !parsed && !queriedContainer
        ? linkAheadRow(search, ranked, options.linkAhead)
        : null;
    const listed = queriedContainer
      ? {
          sourceId: queriedContainer.action.sourceId,
          containerId: queriedContainer.action.containerId,
        }
      : location.kind === "drilled"
        ? { sourceId: location.activeSource, containerId: location.containerId }
        : null;
    const mention =
      listed && !hasSearch && foldersMentionable(referenceKinds)
        ? folderMentionRow(listed, options.catalog)
        : null;
    return [...(mention ? [mention] : []), ...ranked, ...(ahead ? [ahead] : [])];
  };

  const publish = (
    candidate: InternalSuggestionGeneration,
    selection: "reset" | "preserve-active",
  ): boolean => {
    rows = project();
    return lifecycle.update(candidate, session(), selection);
  };

  const advance = (): InternalSuggestionGeneration | null => {
    if (!identity) return null;
    identity = lifecycle.nextGeneration(identity.sessionId);
    return identity;
  };

  function navigate(action: ReferenceNavigationAction, label: string): void {
    if (!location || !identity) return;
    history.push(location);
    location = {
      kind: "drilled",
      activeSource: action.sourceId,
      label,
      ...(action.containerId ? { containerId: action.containerId } : {}),
    };
    query = "";
    loadFailed = false;
    const candidate = advance();
    if (candidate) publish(candidate, "reset");
  }

  function chooseRow(row: ReferenceMenuRow, action: SuggestionChoiceAction): void {
    if (row.kind === "link-ahead") {
      if (settled || !identity) return;
      settled = true;
      options.onLinkAhead?.({ row, triggerRange });
      requestExit?.();
      return;
    }
    if (row.kind !== "file" && row.kind !== "folder-mention") {
      navigate(row.action, row.label);
      if (action === "tab") {
        completedPrefix = row.action.prefix;
        awaitingSegmentEcho = true;
        options.onCompleteSegment({ prefix: row.action.prefix, triggerRange });
      }
      return;
    }
    if (settled || !identity) return;
    settled = true;
    options.onSelect({ row, triggerRange });
    requestExit?.();
  }

  function backtrack(): boolean {
    if (!identity || !location) return false;
    if (explicitUri()) {
      location = history.find((entry) => entry.kind === "root") ?? location;
      history = [];
      query = "";
      completedPrefix = "";
      loadFailed = false;
      const candidate = advance();
      if (candidate) publish(candidate, "reset");
      awaitingSegmentEcho = true;
      options.onCompleteSegment({ prefix: triggerPrefix, triggerRange });
      return true;
    }
    if (location.kind === "root") return false;
    const previous = history.pop();
    if (!previous) return false;
    location = previous;
    query = "";
    incomplete = false;
    loadFailed = false;
    const candidate = advance();
    if (!candidate) return false;
    publish(candidate, "reset");
    return true;
  }

  function dismiss(): void {
    if (!identity || settled) return;
    settled = true;
    requestExit?.();
  }

  let requestExit: (() => void) | null = null;
  let anchorRect: () => DOMRect | null = () => null;
  let lastText = "";
  return {
    menu,
    start(frame) {
      const context = options.openContext();
      if (!context) return frame.requestExit();
      options.catalog.refreshAliases();
      unsubscribe?.();
      requestExit = frame.requestExit;
      anchorRect = frame.anchorRect;
      lastText = frame.text;
      triggerPrefix = frame.text.slice(0, frame.text.length - frame.query.length);
      loadFailed = false;
      location = { kind: "root", warmSources: context.warmSources, works: context.works };
      history = [];
      query = frame.query;
      triggerRange = frame.triggerRange;
      completedPrefix = "";
      referenceKinds = context.referenceKinds;
      settled = false;
      awaitingSegmentEcho = false;
      rows = project();
      identity = lifecycle.open(session());
      unsubscribe = options.catalog.subscribe(() => {
        if (!identity) return;
        if (location?.kind === "root") {
          const next = options.openContext();
          if (next) location = { kind: "root", warmSources: next.warmSources, works: next.works };
        }
        loadFailed = false;
        publish(identity, "preserve-active");
      });
    },
    update(frame) {
      if (!identity) return;
      requestExit = frame.requestExit;
      anchorRect = frame.anchorRect;
      triggerRange = frame.triggerRange;
      if (frame.text === lastText) return;
      lastText = frame.text;
      if (awaitingSegmentEcho) {
        awaitingSegmentEcho = false;
        return;
      }
      query = frame.query;
      options.catalog.refreshAliases();
      const candidate = advance();
      if (candidate) publish(candidate, "reset");
    },
    exit() {
      unsubscribe?.();
      unsubscribe = null;
      requestExit = null;
      const closing = identity;
      identity = null;
      location = null;
      history = [];
      rows = [];
      settled = true;
      awaitingSegmentEcho = false;
      if (closing) lifecycle.close(closing);
    },
    refresh() {
      if (!identity) return false;
      return publish(identity, "preserve-active");
    },
    state() {
      if (!location) return { kind: "closed" };
      const shared = { ...meta(), query, rows };
      return location.kind === "root"
        ? { ...shared, kind: "root", warmSources: location.warmSources }
        : {
            ...shared,
            kind: "drilled",
            activeSource: location.activeSource,
            ...(location.containerId ? { containerId: location.containerId } : {}),
          };
    },
  };
}

function rootRows(
  sourceIds: readonly string[],
  works: readonly ReferenceWork[],
  catalog: ReferenceCatalogPort,
  kinds?: readonly ReferenceKind[],
  includeEmpty = false,
): ReferenceRow[] {
  const rows: ReferenceRow[] = [];
  for (const sourceId of sourceIds) {
    const view = catalog.read(sourceId);
    if (!view) continue;
    const populated = includeEmpty ? null : populatedContainers(view, catalog, kinds);
    const sourceRow = rowForSource(view);
    if (sourceRow && (!populated || populated.has(view.tree.root.entryId))) rows.push(sourceRow);
    appendDescendants(rows, view, view.tree.root.entryId, populated);
  }
  for (const work of works) {
    const view = catalog.read(work.sourceId);
    if (
      !includeEmpty &&
      view &&
      catalog.status(work.sourceId) === "ready" &&
      populatedContainers(view, catalog, kinds).size === 0
    )
      continue;
    const row = rowForWork(work);
    if (row) rows.push(row);
  }
  return rows;
}

function appendDescendants(
  rows: ReferenceRow[],
  view: ReferenceSourceView,
  parentId: string,
  populated: ReadonlySet<string> | null,
): void {
  for (const entry of view.tree.children(parentId)) {
    const row = listed(entry) ? rowForEntry(view, entry) : null;
    if (row && (entry.kind === "file" || !populated || populated.has(entry.entryId)))
      rows.push(row);
    // Only folders on the way to something listable are worth walking.
    if (
      entry.kind === "dir" &&
      (searchableProsePath(writerPath(entry.path)) || UNFILED_PATH.startsWith(`${entry.path}/`))
    )
      appendDescendants(rows, view, entry.entryId, populated);
  }
}

const UNFILED_PATH = `/${UNFILED_ROOT}`;

/** The path as the sidebar shows it: Unfiled is an area of its own, not a hidden folder. */
function writerPath(path: string): string {
  return path === UNFILED_PATH || path.startsWith(`${UNFILED_PATH}/`)
    ? path.slice(UNFILED_PATH.length)
    : path;
}

/** Writer search's rule: dot folders stay out, except notes in `.context`. */
function listed(entry: TreeFile | TreeDirectory): boolean {
  const path = writerPath(entry.path);
  if (entry.kind === "file") return searchableProsePath(path);
  return path !== "" && !hiddenEntry(path);
}

function contextFolder(entry: TreeFile | TreeDirectory): entry is TreeDirectory {
  return entry.kind === "dir" && readSegment(entry.name).name === ".context";
}

function drilledRows(
  location: DrilledLocation,
  catalog: ReferenceCatalogPort,
  kinds?: readonly ReferenceKind[],
): ReferenceRow[] {
  const view = catalog.read(location.activeSource);
  if (!view) return [];
  const populated = populatedContainers(view, catalog, kinds);
  if (!location.containerId) {
    const sourceRow = rowForSource(view);
    return sourceRow && populated.has(view.tree.root.entryId) ? [sourceRow] : [];
  }
  // A folder's notes are listed with it, not behind its hidden `.context` folder.
  const entries = view.tree
    .children(location.containerId)
    .flatMap((entry) => (contextFolder(entry) ? view.tree.children(entry.entryId) : [entry]));
  return entries.flatMap((entry) => {
    if (!listed(entry) || (entry.kind !== "file" && !populated.has(entry.entryId))) return [];
    const row = rowForEntry(view, entry);
    return row ? [row] : [];
  });
}

function foldersMentionable(kinds: readonly ReferenceKind[] | undefined): boolean {
  return !kinds || kinds.includes("folder");
}

function folderMentionRow(
  listed: { sourceId: string; containerId?: string },
  catalog: ReferenceCatalogPort,
): Extract<ReferenceRow, { kind: "folder-mention" }> | null {
  if (!listed.containerId) return null;
  const view = catalog.read(listed.sourceId);
  const entry = view?.tree.entry(listed.containerId);
  return view && entry?.kind === "dir" ? referenceRowForFolder(entry, view.source) : null;
}

function namespaceSourceOf(
  parsed: Address,
  sourceIds: readonly string[],
  works: readonly ReferenceWork[],
  catalog: ReferenceCatalogPort,
): string | undefined {
  const views = sourceIds.flatMap((id) => {
    const view = catalog.read(id);
    return view ? [view] : [];
  });
  const { mount } = parsed;
  if (mount.kind === "scratch" && mount.owner?.kind === "work") {
    const { workHandle } = mount.owner;
    return works.find((work) => work.handle === workHandle)?.sourceId;
  }
  const scheme = sourcePathOf(parsed)?.scheme;
  const candidates = views.filter(({ source }) => source.scheme === scheme);
  if ((mount.kind === "scratch" && mount.owner) || (mount.kind === "uploads" && mount.chatRef)) {
    return candidates.find(({ tree }) => {
      const root = parseToolAddress(tree.root.uri);
      return root && sameMount(root.mount, mount);
    })?.source.id;
  }
  if (mount.kind === "scratch") {
    return (
      candidates.find(({ source }) => source.authority.kind === "lineage")?.source.id ??
      candidates.find(({ source }) => source.authority.kind === "work")?.source.id
    );
  }
  return candidates[0]?.source.id;
}

function populatedContainers(
  view: ReferenceSourceView,
  catalog: ReferenceCatalogPort,
  kinds?: readonly ReferenceKind[],
): Set<string> {
  const { tree, source } = view;
  const populated = new Set<string>();
  const ids = tree.descendants(tree.root.entryId);
  if (catalog.status(source.id) !== "ready") {
    populated.add(tree.root.entryId);
    for (const id of ids) if (tree.entry(id)?.kind === "dir") populated.add(id);
    return populated;
  }
  const folders = foldersMentionable(kinds);
  for (const id of ids) {
    const entry = tree.entry(id);
    // Only what browsing shows can make a folder worth opening.
    if (!entry || !listed(entry)) continue;
    let parentId: string | undefined;
    if (entry.kind === "dir") {
      if (!folders || !folderReferenceForEntry(entry, source)) continue;
      parentId = entry.entryId;
    } else {
      const row = referenceRowForFile(entry, source);
      if (!row || (kinds && !kinds.includes(row.fileKind))) continue;
      parentId = entry.parentId;
    }
    while (parentId && !populated.has(parentId)) {
      populated.add(parentId);
      const parent = tree.entry(parentId);
      parentId = parent?.parentId ?? undefined;
    }
  }
  return populated;
}

function rowForWork(work: ReferenceWork): Extract<ReferenceRow, { kind: "authority" }> {
  return {
    kind: "authority",
    authorityKind: "work",
    rowId: `authority:${work.sourceId}`,
    label: work.name,
    location: "",
    matchAliases: [work.handle],
    action: {
      type: "navigate",
      prefix: `@${work.handle}/`,
      sourceId: work.sourceId,
    },
  };
}

function rowForSource(view: ReferenceSourceView): ReferenceRow | null {
  const { source, tree } = view;
  const prefix = referenceUriForAuthority(tree.root.uri, source.authority);
  if (!prefix) return null;
  return {
    kind: "source",
    rowId: `source:${source.id}`,
    label: tree.root.name,
    location: source.ownerLabel,
    matchAliases: [source.scheme],
    action: { type: "navigate", prefix, sourceId: source.id, containerId: tree.root.entryId },
  };
}

function rowForEntry(
  view: ReferenceSourceView,
  entry: TreeFile | TreeDirectory,
): ReferenceRow | null {
  if (entry.kind === "file") return referenceRowForFile(entry, view.source);
  const reference = folderReferenceForEntry(entry, view.source);
  if (!reference) return null;
  const { uri: prefix } = reference;
  return {
    kind: "folder",
    rowId: `folder:${view.source.id}:${entry.entryId}`,
    label: entry.name,
    ...(entry.suffix ? { suffix: entry.suffix } : {}),
    location: locationOf(entry.path),
    matchAliases: [],
    action: {
      type: "navigate",
      prefix: prefix.endsWith("/") ? prefix : `${prefix}/`,
      sourceId: view.source.id,
      containerId: entry.entryId,
    },
  };
}

function linkAheadRow(
  search: string,
  ranked: readonly ReferenceRow[],
  linkAhead: NonNullable<ReferenceBrowserOptions["linkAhead"]>,
): LinkAheadRow | null {
  const name = search.trim();
  if (!name) return null;
  const typed = parseDocumentFilename(name);
  const named = matchDocumentPath(
    ranked.filter((row) => row.kind === "file"),
    normalizeReferenceName(name),
    (row) => normalizeReferenceName(row.label),
  );
  if (named) return null;
  const target = linkAhead(name);
  return target
    ? {
        kind: "link-ahead",
        rowId: "link-ahead",
        label: typed.ok ? renderFilename(typed.value.name, typed.value.extension) : name,
        uri: target.uri,
      }
    : null;
}
