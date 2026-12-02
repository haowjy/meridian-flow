import {
  API_ACCOUNT_CONTEXT_SOURCES_PATH,
  API_AUTH_ME_PATH,
  apiProjectContextSourcesPath,
  type ContextSource,
  canonicalLeaf,
  childAtSegment,
  loroRoomName,
  sourceAddress,
  type TreeListRef,
} from "@meridian/contracts/protocol";
import {
  childrenOf,
  sourceRoot,
  type TreeNode,
  type TreeProjection,
  userActor,
} from "@meridian/project-tree";
import { CliError } from "../../core/cli-error";
import type { Session } from "../../core/session";
import { unknownJsonResponse } from "../../core/session";
import { TreeList } from "./tree-list";
import type { ResolvedUri } from "./uri";

function isSource(value: unknown): value is ContextSource {
  const source = value as Partial<ContextSource> | null;
  return (
    typeof source?.id === "string" &&
    typeof source.scheme === "string" &&
    typeof source.owner?.kind === "string"
  );
}

async function sourcesOf(session: Session, path: string): Promise<ContextSource[]> {
  const body = (await session.request("GET", path, undefined, {
    decode: unknownJsonResponse,
  })) as { sources?: unknown } | null;
  if (!Array.isArray(body?.sources) || !body.sources.every(isSource))
    throw new CliError("http_error", `GET ${path}: invalid response`, { malformedResponse: true });
  return body.sources;
}

async function accountId(session: Session): Promise<string> {
  const body = (await session.request("GET", API_AUTH_ME_PATH, undefined, {
    decode: unknownJsonResponse,
  })) as { user?: { userId?: unknown } } | null;
  const id = body?.user?.userId;
  if (typeof id !== "string")
    throw new CliError("http_error", `GET ${API_AUTH_ME_PATH}: invalid response`, {
      malformedResponse: true,
    });
  return id;
}

function ownedBy(source: ContextSource, target: ResolvedUri): boolean {
  const { owner } = source;
  if (target.rootThreadId)
    return owner.kind === "lineage" && owner.rootThreadId === target.rootThreadId;
  if (target.workId) return owner.kind === "work" && owner.workId === target.workId;
  return owner.kind === "project" || owner.kind === "account";
}

export type OpenedTree = { list: TreeList; source: ContextSource; actor: string };

export class Trees {
  private readonly lists = new Map<string, Promise<TreeList>>();
  private readonly sources = new Map<string, Promise<ContextSource[]>>();
  private userId: Promise<string> | undefined;

  constructor(
    private readonly session: Session,
    private readonly projectId: string,
  ) {}

  async at(target: ResolvedUri): Promise<OpenedTree> {
    const account = target.scheme === "user";
    const sourcesPath = account
      ? API_ACCOUNT_CONTEXT_SOURCES_PATH
      : apiProjectContextSourcesPath(this.projectId);
    let pending = this.sources.get(sourcesPath);
    if (!pending) {
      pending = sourcesOf(this.session, sourcesPath);
      this.sources.set(sourcesPath, pending);
    }
    this.userId ??= accountId(this.session);
    const [sources, userId] = await Promise.all([pending, this.userId]);
    const source = sources.find(
      (entry) => entry.scheme === target.scheme && ownedBy(entry, target),
    );
    if (!source)
      throw new CliError("not_found", `No source for ${target.uri}`, {
        hint: "Check the scheme and its Work or chat owner.",
      });
    const ref: TreeListRef = account
      ? { kind: "account", userId }
      : target.workId
        ? { kind: "work-scratch", workId: target.workId }
        : target.rootThreadId
          ? { kind: "lineage-scratch", rootThreadId: target.rootThreadId }
          : { kind: "project", projectId: this.projectId };
    const key = loroRoomName({ kind: "tree", list: ref });
    const actor = userActor(userId);
    let opened = this.lists.get(key);
    if (!opened) {
      opened = TreeList.open(this.session, ref, actor);
      this.lists.set(key, opened);
    }
    return { list: await opened, source, actor };
  }

  async close() {
    for (const opened of this.lists.values())
      await opened.then(
        (list) => list.close(),
        () => {},
      );
  }
}

function childAt(kids: readonly TreeNode[], segment: string, last: boolean): TreeNode | undefined {
  if (!last) return childAtSegment(kids, segment, "folder");
  const exact = childAtSegment(kids, segment);
  if (exact) return exact;
  const alias = childAtSegment(kids, canonicalLeaf(segment));
  return alias?.kind === "document" ? alias : undefined;
}

export type PathLookup = {
  node: TreeNode | undefined;
  parent: string;
  missing: string[];
};

export function lookupPath(
  projection: TreeProjection,
  source: ContextSource,
  path: string,
): PathLookup {
  const segments = path.split("/").filter(Boolean);
  let parent = sourceRoot(source.id);
  for (const [at, segment] of segments.entries()) {
    const last = at === segments.length - 1;
    const found = childAt(childrenOf(projection, parent), segment, last);
    if (!found || (!last && found.kind !== "folder"))
      return { node: undefined, parent, missing: segments.slice(at, -1) };
    if (last) return { node: found, parent, missing: [] };
    parent = found.id;
  }
  return { node: undefined, parent, missing: [] };
}

export function uriIn(source: ContextSource, path: string): string {
  return sourceAddress(source.scheme, path, source.authority).normalized;
}
