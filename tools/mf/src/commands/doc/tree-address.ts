import { visibleMountedPath } from "@meridian/contracts/address";
import {
  API_AUTH_ME_PATH,
  canonicalLeaf,
  childAtSegment,
  loroRoomName,
  type TreeListRef,
} from "@meridian/contracts/protocol";
import {
  childrenOf,
  ROOT,
  type TreeNode,
  type TreeProjection,
  userActor,
} from "@meridian/project-tree";
import { CliError } from "../../core/cli-error";
import type { Session } from "../../core/session";
import { unknownJsonResponse } from "../../core/session";
import { TreeList } from "./tree-list";
import type { ResolvedUri } from "./uri";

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

export type OpenedTree = { list: TreeList; actor: string };

export class Trees {
  private readonly lists = new Map<string, Promise<TreeList>>();
  private userId: Promise<string> | undefined;

  constructor(
    private readonly session: Session,
    private readonly projectId: string,
  ) {}

  async at(target: ResolvedUri): Promise<OpenedTree> {
    const account = target.scheme === "home";
    this.userId ??= accountId(this.session);
    const userId = await this.userId;
    const ref: TreeListRef = account
      ? { kind: "account", userId }
      : target.workId
        ? { kind: "work-scratch", workId: target.workId }
        : target.rootThreadId
          ? { kind: "lineage-scratch", rootThreadId: target.rootThreadId }
          : { kind: "project", projectId: target.spaceMount?.targetSpaceId ?? this.projectId };
    const key = loroRoomName({ kind: "tree", list: ref });
    const actor = userActor(userId);
    let opened = this.lists.get(key);
    if (!opened) {
      opened = TreeList.open(this.session, ref, actor);
      this.lists.set(key, opened);
    }
    return { list: await opened, actor };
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

export function lookupPath(projection: TreeProjection, target: ResolvedUri): PathLookup {
  const segments = target.path.split("/").filter(Boolean);
  let parent = ROOT;
  for (const [at, segment] of segments.entries()) {
    const last = at === segments.length - 1;
    const found = childAt(
      childrenOf(projection, parent).filter((node) => node.kind !== "mount"),
      segment,
      last,
    );
    if (at === 0 && found && target.spaceMount && !visibleMountedPath(found.name))
      throw new CliError("not_found", `No mounted path at ${target.uri}`);
    if (!found || (!last && found.kind !== "folder"))
      return { node: undefined, parent, missing: segments.slice(at, -1) };
    if (last) return { node: found, parent, missing: [] };
    parent = found.id;
  }
  return { node: undefined, parent, missing: [] };
}
