import type { WorkHandle } from "@meridian/contracts";
import { matchDocumentPath } from "@meridian/contracts";
import {
  type Address,
  hiddenEntry,
  parseToolAddress,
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
  type FolderReference,
  folderReferenceForEntry,
  locationOf,
  normalizeReferenceName,
  type ReferenceKind,
  type ReferenceRow,
  type ReferenceSourceView,
  type ReferenceTerminalRow,
  rankReferenceRows,
  referenceRowForFile,
  referenceRowForFolder,
} from "./reference-policy";
import {
  createSuggestionDriverCore,
  type SuggestionDriver,
  type SuggestionTriggerRange,
} from "./suggestion-driver";
import type {
  InternalSuggestionGeneration,
  InternalSuggestionSession,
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
  incomplete: boolean;
  loadFailed: boolean;
  containerLabel: string | null;
  containerScheme: ProjectContextTreeScheme | null;
  /** Canonical folder reference for the active container when the path names it with no search remainder. */
  containerReference: FolderReference | null;
  /** Every row is in one folder: the writer opened it or typed its path. */
  inFolder: boolean;
  onBack: (() => void) | null;
};

export type LinkAheadRow = {
  kind: "link-ahead";
  rowId: "link-ahead";
  label: string;
  uri: string;
};

export type ReferenceMenuRow = ReferenceRow | LinkAheadRow;

export type ReferenceBrowserOpenContext = Readonly<{
  warmSources: readonly string[];
  works: readonly ReferenceWork[];
  referenceKinds?: readonly ReferenceKind[];
  unfiledLabel?: string;
  areaMarker?: string;
}>;

export type ReferenceBrowserController = SuggestionDriver<
  never,
  ReferenceMenuRow,
  ReferenceBrowserMeta
>;

export type ReferenceBrowserOptions = {
  catalog: ReferenceCatalogPort;
  openContext: () => ReferenceBrowserOpenContext | null;
  label: () => string;
  onSelect: (input: { row: ReferenceTerminalRow; triggerRange: SuggestionTriggerRange }) => void;
  onCompleteSegment: (input: { prefix: string; triggerRange: SuggestionTriggerRange }) => void;
  onDismiss?: () => void;
  linkAhead?: (name: string) => { uri: string } | null;
  onLinkAhead?: (input: { row: LinkAheadRow; triggerRange: SuggestionTriggerRange }) => void;
};

type ContainerRow = Extract<ReferenceRow, { kind: "source" | "folder" | "authority" }>;

type ContainerRoots = {
  unfiledBase: string;
  unfiledRoot: string;
  sourceRoots: ReadonlyMap<string, string>;
};

const UNFILED_PATH = `/${UNFILED_ROOT}`;

export function createReferenceBrowserController(
  options: ReferenceBrowserOptions,
): ReferenceBrowserController {
  const { menu, lifecycle } = createSuggestionDriverCore<ReferenceMenuRow, ReferenceBrowserMeta>();
  let identity: InternalSuggestionGeneration | null = null;
  let openContext: ReferenceBrowserOpenContext | null = null;
  let query = "";
  let triggerRange = { from: 0, to: 0 };
  let rows: readonly ReferenceMenuRow[] = [];
  let searchText = "";
  let incomplete = false;
  let loadFailed = false;
  let activeContainer: ContainerRow | null = null;
  let containerLabel: string | null = null;
  let containerScheme: ProjectContextTreeScheme | null = null;
  let containerReference: FolderReference | null = null;
  let inFolder = false;
  let settled = false;
  let unsubscribe: (() => void) | null = null;
  let requestExit: (() => void) | null = null;
  let anchorRect: () => DOMRect | null = () => null;
  let lastText = "";

  const goBack = (): void => {
    if (!identity) return;
    const context = options.openContext() ?? openContext;
    if (!context) return;
    const roots = resolveContainerRoots(
      containerSourceIdsOf(context),
      context.works,
      options.catalog,
      context.unfiledLabel,
      context.areaMarker,
    );
    const prefix = parentWriterPathOf(activeContainer, options.catalog, roots);
    options.onCompleteSegment({ prefix, triggerRange });
  };

  const meta = (): ReferenceBrowserMeta => ({
    incomplete,
    loadFailed,
    containerLabel,
    containerScheme,
    containerReference,
    inFolder,
    onBack: inFolder ? goBack : null,
  });

  const session = (): InternalSuggestionSession<ReferenceMenuRow, ReferenceBrowserMeta> => ({
    items: rows,
    keepOpenWhenEmpty: true,
    rowId: (row) => row.rowId,
    defaultActive: (row) => row.kind !== "link-ahead",
    query: searchText,
    anchorRect,
    label: options.label(),
    meta: meta(),
    choose: chooseRow,
    dismiss,
  });

  const project = (): readonly ReferenceMenuRow[] => {
    const context = options.openContext() ?? openContext;
    if (!context) return [];
    const { warmSources, works, referenceKinds, unfiledLabel, areaMarker } = context;

    const withoutAt = query.startsWith("@") ? query.slice(1) : query;
    const pathQuery = withoutAt.startsWith("/") ? withoutAt.slice(1) : withoutAt;
    const containerSourceIds = containerSourceIdsOf(context);
    const roots = resolveContainerRoots(
      containerSourceIds,
      works,
      options.catalog,
      unfiledLabel,
      areaMarker,
    );

    const matched = pathQuery.includes("/")
      ? findActiveContainer(pathQuery, containerSourceIds, works, options.catalog, roots)
      : null;
    activeContainer = matched?.container ?? null;

    // Only non-space mounts whose tree hasn't loaded yet fall back to address parsing.
    const fallbackAddress =
      !activeContainer && pathQuery.includes("/") ? parseToolAddress(pathQuery) : null;
    const unloadedNamespace =
      fallbackAddress && fallbackAddress.mount.kind !== "space" ? fallbackAddress : null;
    const namespaceSource = unloadedNamespace
      ? namespaceSourceOf(unloadedNamespace, containerSourceIds, works, options.catalog)
      : undefined;
    const fallbackAt = unloadedNamespace ? sourcePathOf(unloadedNamespace) : null;

    const targetSource = activeContainer?.action.sourceId ?? namespaceSource ?? null;

    if (targetSource) {
      const status = options.catalog.status(targetSource);
      loadFailed = status === "error";
      incomplete = status === "loading";
    } else if (warmSources.length === 0) {
      const status = options.catalog.status("");
      loadFailed = status === "error";
      incomplete = status === "loading";
    } else {
      loadFailed = warmSources.some((id) => options.catalog.status(id) === "error");
      incomplete =
        !loadFailed && warmSources.some((id) => options.catalog.status(id) === "loading");
    }

    const candidates = activeContainer
      ? drilledRows(
          activeContainer.action.sourceId,
          activeContainer.action.containerId,
          options.catalog,
          roots,
          referenceKinds,
        )
      : namespaceSource
        ? []
        : rootRows(warmSources, works, options.catalog, roots, referenceKinds);

    searchText = matched ? matched.remainder : pathQuery;
    const hasSearch = searchText.length > 0 && fallbackAt?.path !== "";
    inFolder = activeContainer !== null || namespaceSource !== undefined;
    containerLabel = hasSearch ? null : (activeContainer?.label ?? null);
    containerScheme =
      !hasSearch && !activeContainer && fallbackAt?.path === "" ? fallbackAt.scheme : null;

    const ranked = rankReferenceRows(candidates, searchText, {
      kinds: referenceKinds,
      aliases: options.catalog.aliases(),
      recentDocumentIds: options.catalog.recent(),
    });
    const ahead =
      options.linkAhead && !activeContainer && !namespaceSource && !withoutAt.startsWith("/")
        ? linkAheadRow(searchText, ranked, options.linkAhead)
        : null;
    const mention =
      activeContainer && !hasSearch && foldersMentionable(referenceKinds)
        ? folderMentionRow(
            activeContainer.action.sourceId,
            activeContainer.action.containerId,
            options.catalog,
            roots,
          )
        : null;
    containerReference = mention?.action.reference ?? null;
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

  function chooseRow(row: ReferenceMenuRow): void {
    if (row.kind === "link-ahead") {
      if (settled || !identity) return;
      settled = true;
      options.onLinkAhead?.({ row, triggerRange });
      requestExit?.();
      return;
    }
    if (row.kind !== "file" && row.kind !== "folder-mention") {
      options.onCompleteSegment({ prefix: row.action.writerPath, triggerRange });
      return;
    }
    if (settled || !identity) return;
    settled = true;
    options.onSelect({ row, triggerRange });
    requestExit?.();
  }

  function dismiss(): void {
    if (!identity || settled) return;
    settled = true;
    requestExit?.();
    options.onDismiss?.();
  }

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
      openContext = context;
      query = frame.query;
      triggerRange = frame.triggerRange;
      settled = false;
      rows = project();
      identity = lifecycle.open(session());
      unsubscribe = options.catalog.subscribe(() => {
        if (!identity) return;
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
      openContext = null;
      activeContainer = null;
      containerReference = null;
      rows = [];
      settled = true;
      if (closing) lifecycle.close(closing);
    },
  };
}

function withTrailingSlash(prefix: string): string {
  return prefix.endsWith("/") ? prefix : `${prefix}/`;
}

function containerSourceIdsOf(context: ReferenceBrowserOpenContext): string[] {
  const ids = [...context.warmSources];
  for (const work of context.works) {
    if (!ids.includes(work.sourceId)) ids.push(work.sourceId);
  }
  return ids;
}

function isPrimarySpaceView(view: ReferenceSourceView): boolean {
  return view.source.scheme === "space" && !view.source.ownerLabel;
}

function rawSourceRootLabel(view: ReferenceSourceView): string {
  if (isPrimarySpaceView(view)) return "";
  if (view.source.ownerLabel) return view.source.ownerLabel;
  return view.tree.root.name;
}

function sourceDisambiguator(view: ReferenceSourceView): string {
  const { authority } = view.source;
  if (authority.kind === "work") return authority.workHandle ?? "work";
  if (authority.kind === "chat") return authority.chatRef ?? "chat";
  if (authority.kind === "lineage") return authority.rootThreadRef || "scratch";
  return view.source.scheme;
}

/**
 * Assigns every top-level container a unique writer-path root. Space folders keep their
 * bare name; a colliding built-in area or Work gets a distinguishing spelling so every
 * row in the menu round-trips through the typed text.
 */
function resolveContainerRoots(
  sourceIds: readonly string[],
  works: readonly ReferenceWork[],
  catalog: ReferenceCatalogPort,
  unfiledLabel?: string,
  areaMarker = "area",
): ContainerRoots {
  const claimed = new Set<string>();
  const claimUnique = (base: string, disambiguator: string): string => {
    const lower = base.toLocaleLowerCase();
    if (!claimed.has(lower)) {
      claimed.add(lower);
      return base;
    }
    let attempt = `${base} (${disambiguator})`;
    let counter = 2;
    while (claimed.has(attempt.toLocaleLowerCase())) {
      attempt = `${base} (${disambiguator} ${counter})`;
      counter += 1;
    }
    claimed.add(attempt.toLocaleLowerCase());
    return attempt;
  };

  for (const sourceId of sourceIds) {
    const view = catalog.read(sourceId);
    if (!view || !isPrimarySpaceView(view)) continue;
    for (const entry of view.tree.children(view.tree.root.entryId)) {
      if (entry.kind === "dir" && entry.path !== UNFILED_PATH && listed(entry)) {
        claimed.add(dirSegment(entry).toLocaleLowerCase());
      }
    }
  }

  const unfiledBase = unfiledLabel ?? UNFILED_ROOT.split("/").pop() ?? "unfiled";
  const unfiledRoot = claimUnique(unfiledBase, areaMarker);

  const sourceRoots = new Map<string, string>();
  for (const sourceId of sourceIds) {
    const view = catalog.read(sourceId);
    if (!view || isPrimarySpaceView(view) || view.source.authority.kind === "work") continue;
    const base = rawSourceRootLabel(view);
    if (base) sourceRoots.set(sourceId, claimUnique(base, sourceDisambiguator(view)));
  }

  for (const work of works) {
    if (sourceRoots.has(work.sourceId)) continue;
    sourceRoots.set(work.sourceId, claimUnique(work.name, work.handle));
  }

  for (const sourceId of sourceIds) {
    if (sourceRoots.has(sourceId)) continue;
    const view = catalog.read(sourceId);
    if (!view || isPrimarySpaceView(view)) continue;
    const base = rawSourceRootLabel(view);
    if (base) sourceRoots.set(sourceId, claimUnique(base, sourceDisambiguator(view)));
  }

  return { unfiledBase, unfiledRoot, sourceRoots };
}

function resolvedRootLabel(view: ReferenceSourceView, roots: ContainerRoots): string {
  if (isPrimarySpaceView(view)) return "";
  return roots.sourceRoots.get(view.source.id) ?? rawSourceRootLabel(view);
}

function containerWriterPath(
  view: ReferenceSourceView,
  entry: TreeDirectory,
  roots: ContainerRoots,
): string {
  if (entry.entryId === view.tree.root.entryId) {
    const root = resolvedRootLabel(view, roots);
    return root ? withTrailingSlash(root) : "";
  }
  if (
    view.source.scheme === "space" &&
    (entry.path === UNFILED_PATH || entry.path.startsWith(`${UNFILED_PATH}/`))
  ) {
    const rest = entry.path
      .slice(UNFILED_PATH.length)
      .split("/")
      .filter((segment) => segment && !hiddenEntry(segment));
    return withTrailingSlash([roots.unfiledRoot, ...rest].join("/"));
  }
  const root = resolvedRootLabel(view, roots);
  const segments = entry.path.split("/").filter((segment) => segment && !hiddenEntry(segment));
  const full = root ? [root, ...segments] : segments;
  return full.length > 0 ? withTrailingSlash(full.join("/")) : "";
}

function dirSegment(entry: TreeDirectory): string {
  return (
    entry.path
      .split("/")
      .filter((segment) => segment && !hiddenEntry(segment))
      .at(-1) ?? entry.name
  );
}

function matchSegment<T extends { segment: string }>(
  candidates: readonly T[],
  segment: string,
): T | null {
  const exact = candidates.filter((candidate) => candidate.segment === segment);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;
  const lower = segment.toLocaleLowerCase();
  const folded = candidates.filter((candidate) => candidate.segment.toLocaleLowerCase() === lower);
  return folded.length === 1 ? folded[0]! : null;
}

function findUnfiledEntry(view: ReferenceSourceView, dir: TreeDirectory): TreeDirectory | null {
  let current: TreeDirectory | undefined = dir;
  while (current && current.path !== UNFILED_PATH) {
    current = view.tree
      .children(current.entryId)
      .find(
        (child): child is TreeDirectory =>
          child.kind === "dir" &&
          (child.path === UNFILED_PATH || UNFILED_PATH.startsWith(`${child.path}/`)),
      );
  }
  return current ?? null;
}

/**
 * Matches typed paths against containers segment by segment (never visits files or unrelated
 * subtrees). Exact case wins at each segment; case-insensitive matches only when unambiguous.
 */
function findActiveContainer(
  pathQuery: string,
  sourceIds: readonly string[],
  works: readonly ReferenceWork[],
  catalog: ReferenceCatalogPort,
  roots: ContainerRoots,
): { container: ContainerRow; remainder: string } | null {
  const firstSlash = pathQuery.indexOf("/");
  if (firstSlash <= 0) return null;
  const firstSegment = pathQuery.slice(0, firstSlash);

  type RootCandidate = {
    segment: string;
    row: ContainerRow;
    view: ReferenceSourceView | null;
    dirId: string | null;
  };
  const rootCandidates: RootCandidate[] = [];

  for (const sourceId of sourceIds) {
    const view = catalog.read(sourceId);
    if (!view) continue;
    if (isPrimarySpaceView(view)) {
      for (const entry of view.tree.children(view.tree.root.entryId)) {
        if (entry.kind !== "dir") continue;
        if (listed(entry) && entry.path !== UNFILED_PATH) {
          const row = rowForEntry(view, entry, roots);
          if (row?.kind === "folder") {
            rootCandidates.push({
              segment: dirSegment(entry),
              row,
              view,
              dirId: entry.entryId,
            });
          }
        } else if (entry.path === UNFILED_PATH || UNFILED_PATH.startsWith(`${entry.path}/`)) {
          const unfiled = findUnfiledEntry(view, entry);
          if (unfiled) {
            const row = rowForEntry(view, unfiled, roots);
            if (row?.kind === "folder") {
              rootCandidates.push({
                segment: roots.unfiledRoot,
                row,
                view,
                dirId: unfiled.entryId,
              });
            }
          }
        }
      }
    } else {
      const rootLabel = resolvedRootLabel(view, roots);
      if (!rootLabel) continue;
      const row = rowForSource(view, roots);
      if (row) {
        rootCandidates.push({
          segment: rootLabel,
          row,
          view,
          dirId: view.tree.root.entryId,
        });
      }
    }
  }

  for (const work of works) {
    if (catalog.read(work.sourceId)) continue;
    const row = rowForWork(work, catalog, roots);
    rootCandidates.push({
      segment: row.label,
      row,
      view: null,
      dirId: null,
    });
  }

  const rootMatch = matchSegment(rootCandidates, firstSegment);
  if (!rootMatch) return null;

  let currentRow = rootMatch.row;
  let pos = firstSlash + 1;

  if (rootMatch.view && rootMatch.dirId) {
    const view = rootMatch.view;
    let dirId = rootMatch.dirId;
    while (true) {
      const nextSlash = pathQuery.indexOf("/", pos);
      if (nextSlash <= pos) break;
      const segment = pathQuery.slice(pos, nextSlash);
      const childDirs = view.tree.children(dirId).flatMap((entry) => {
        if (entry.kind !== "dir" || !listed(entry)) return [];
        const row = rowForEntry(view, entry, roots);
        return row?.kind === "folder"
          ? [{ segment: dirSegment(entry), row, dirId: entry.entryId }]
          : [];
      });
      const childMatch = matchSegment(childDirs, segment);
      if (!childMatch) break;
      currentRow = childMatch.row;
      dirId = childMatch.dirId;
      pos = nextSlash + 1;
    }
  }

  return { container: currentRow, remainder: pathQuery.slice(pos) };
}

function parentWriterPathOf(
  container: ContainerRow | null,
  catalog: ReferenceCatalogPort,
  roots: ContainerRoots,
): string {
  if (container?.kind !== "folder" || !container.action.containerId) return "";
  const view = catalog.read(container.action.sourceId);
  if (!view) return "";
  const entry = view.tree.entry(container.action.containerId);
  if (!entry?.parentId) return "";
  if (entry.parentId === view.tree.root.entryId) {
    return containerWriterPath(view, view.tree.root, roots);
  }
  const parent = view.tree.entry(entry.parentId);
  if (parent?.kind !== "dir" || !listed(parent)) return "";
  return containerWriterPath(view, parent, roots);
}

function rootRows(
  sourceIds: readonly string[],
  works: readonly ReferenceWork[],
  catalog: ReferenceCatalogPort,
  roots: ContainerRoots,
  kinds?: readonly ReferenceKind[],
): ReferenceRow[] {
  const rows: ReferenceRow[] = [];
  for (const sourceId of sourceIds) {
    const view = catalog.read(sourceId);
    if (!view) continue;
    const populated = populatedContainers(view, catalog, kinds);
    const sourceRow = rowForSource(view, roots);
    if (sourceRow && populated.has(view.tree.root.entryId)) rows.push(sourceRow);
    appendDescendants(rows, view, view.tree.root.entryId, populated, roots);
  }
  for (const work of works) {
    const view = catalog.read(work.sourceId);
    if (
      view &&
      catalog.status(work.sourceId) === "ready" &&
      populatedContainers(view, catalog, kinds).size === 0
    )
      continue;
    rows.push(rowForWork(work, catalog, roots));
  }
  return rows;
}

function appendDescendants(
  rows: ReferenceRow[],
  view: ReferenceSourceView,
  parentId: string,
  populated: ReadonlySet<string>,
  roots: ContainerRoots,
): void {
  for (const entry of view.tree.children(parentId)) {
    const row = listed(entry) ? rowForEntry(view, entry, roots) : null;
    if (row && (entry.kind === "file" || populated.has(entry.entryId))) rows.push(row);
    // Only folders on the way to something listable are worth walking.
    if (
      entry.kind === "dir" &&
      (searchableProsePath(writerPath(entry.path)) || UNFILED_PATH.startsWith(`${entry.path}/`))
    )
      appendDescendants(rows, view, entry.entryId, populated, roots);
  }
}

/** The path as the sidebar shows it: Unfiled is an area of its own, not a hidden folder. */
function writerPath(path: string): string {
  return path === UNFILED_PATH || path.startsWith(`${UNFILED_PATH}/`)
    ? path.slice(UNFILED_PATH.length)
    : path;
}

/** Writer search's rule: dot folders stay out, except notes in `.context` and the Unfiled area root. */
function listed(entry: TreeFile | TreeDirectory): boolean {
  if (entry.kind === "dir" && entry.path === UNFILED_PATH) return true;
  const path = writerPath(entry.path);
  if (entry.kind === "file") return searchableProsePath(path);
  return path !== "" && !hiddenEntry(path);
}

function contextFolder(entry: TreeFile | TreeDirectory): entry is TreeDirectory {
  return entry.kind === "dir" && readSegment(entry.name).name === ".context";
}

function drilledRows(
  sourceId: string,
  containerId: string | undefined,
  catalog: ReferenceCatalogPort,
  roots: ContainerRoots,
  kinds?: readonly ReferenceKind[],
): ReferenceRow[] {
  const view = catalog.read(sourceId);
  if (!view) return [];
  const populated = populatedContainers(view, catalog, kinds);
  const targetId = containerId ?? view.tree.root.entryId;
  // A folder's notes are listed with it, not behind its hidden `.context` folder.
  const entries = view.tree
    .children(targetId)
    .flatMap((entry) => (contextFolder(entry) ? view.tree.children(entry.entryId) : [entry]));
  return entries.flatMap((entry) => {
    if (!listed(entry) || (entry.kind !== "file" && !populated.has(entry.entryId))) return [];
    const row = rowForEntry(view, entry, roots);
    return row ? [row] : [];
  });
}

function foldersMentionable(kinds: readonly ReferenceKind[] | undefined): boolean {
  return !kinds || kinds.includes("folder");
}

function folderMentionRow(
  sourceId: string,
  containerId: string | undefined,
  catalog: ReferenceCatalogPort,
  roots: ContainerRoots,
): Extract<ReferenceRow, { kind: "folder-mention" }> | null {
  const view = catalog.read(sourceId);
  if (!view) return null;
  const entry = view.tree.entry(containerId ?? view.tree.root.entryId);
  if (entry?.kind !== "dir") return null;
  const row = referenceRowForFolder(entry, view.source);
  if (!row) return null;
  if (view.source.scheme === "space" && entry.path === UNFILED_PATH) {
    const label = roots.unfiledRoot;
    return {
      ...row,
      label,
      location: "",
      action: { type: "select", reference: { ...row.action.reference, label } },
    };
  }
  return row;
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

function rowForWork(
  work: ReferenceWork,
  catalog: ReferenceCatalogPort,
  roots: ContainerRoots,
): Extract<ReferenceRow, { kind: "authority" }> {
  const view = catalog.read(work.sourceId);
  const label = roots.sourceRoots.get(work.sourceId) ?? work.name;
  return {
    kind: "authority",
    authorityKind: "work",
    rowId: `authority:${work.sourceId}`,
    label,
    location: "",
    matchAliases: label === work.name ? [work.handle] : [work.name, work.handle],
    action: {
      type: "navigate",
      writerPath: withTrailingSlash(label),
      sourceId: work.sourceId,
      ...(view ? { containerId: view.tree.root.entryId } : {}),
    },
  };
}

function rowForSource(
  view: ReferenceSourceView,
  roots: ContainerRoots,
): Extract<ReferenceRow, { kind: "source" }> | null {
  const { source, tree } = view;
  const writerPath = containerWriterPath(view, tree.root, roots);
  if (!writerPath) return null;
  const rootLabel = resolvedRootLabel(view, roots);
  const label = source.authority.kind === "work" ? tree.root.name : rootLabel || tree.root.name;
  const location = source.authority.kind === "work" ? rootLabel : source.ownerLabel;
  const aliases = [source.scheme, tree.root.name, source.ownerLabel].filter(Boolean);
  return {
    kind: "source",
    rowId: `source:${source.id}`,
    label,
    location,
    matchAliases: aliases,
    action: {
      type: "navigate",
      writerPath,
      sourceId: source.id,
      containerId: tree.root.entryId,
    },
  };
}

function rowForEntry(
  view: ReferenceSourceView,
  entry: TreeFile | TreeDirectory,
  roots: ContainerRoots,
): ReferenceRow | null {
  if (entry.kind === "file") return referenceRowForFile(entry, view.source);
  const reference = folderReferenceForEntry(entry, view.source);
  if (!reference) return null;
  const isUnfiled = view.source.scheme === "space" && entry.path === UNFILED_PATH;
  const label = isUnfiled ? roots.unfiledRoot : entry.name;
  return {
    kind: "folder",
    rowId: `folder:${view.source.id}:${entry.entryId}`,
    label,
    ...(entry.suffix ? { suffix: entry.suffix } : {}),
    location: isUnfiled ? "" : locationOf(entry.path),
    matchAliases: isUnfiled ? [roots.unfiledBase, entry.name] : [],
    action: {
      type: "navigate",
      writerPath: containerWriterPath(view, entry, roots),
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
