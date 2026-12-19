import type { DocumentToolCommand } from "@meridian/agent-edit/integration";
import { modelResult } from "@meridian/agent-edit/integration";
import type { DocumentId, DraftId, ThreadId, TurnId } from "@meridian/contracts";
import {
  isReservedCommentPath,
  parseToolAddress,
  visibleMountedPath,
} from "@meridian/contracts/address";
import type { ModelEditKey } from "@meridian/contracts/drafts";
import { pathOf } from "@meridian/project-tree";
import { contextPortForThread, type InstructionTarget } from "../../domains/context/index.js";
import type { ShownDelta } from "../../domains/context/tree-commands/names-shown.js";
import {
  type Placement,
  runTreeCommand,
  type TreeCommand,
  type TreeResult,
} from "../../domains/context/tree-commands/tree-commands.js";
import {
  type FileGrant,
  type FileTarget,
  isFileAccessDenied,
  runWithEditGrants,
} from "../../domains/file-policy/index.js";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import { threadContainerTarget } from "../file-targets.js";
import { RESERVED_COMMENT_PATH_MESSAGE } from "./document-tools.js";
import { fileAccessDeniedError, firstRefusal } from "./file-access.js";
import { areaOfPath, namesEvidence, shownNamesOf } from "./shown-paths.js";
import {
  contextErrorMessage,
  operationFailed,
  type ToolCall,
  type ToolWiringDeps,
  writeToolError,
} from "./tool-context.js";
import { prepareCopies, recordCopies } from "./tree-copy-across.js";

type TreeToolInput = Extract<DocumentToolCommand, { command: "move" | "delete" | "create" }>;

function commandOf(input: TreeToolInput): TreeCommand {
  switch (input.command) {
    case "create":
    case "delete":
      return { command: input.command, path: input.path };
    case "move": {
      const from = input.from.paths ?? (input.from.path === undefined ? [] : [input.from.path]);
      return {
        command: "move",
        from,
        path: input.path,
        many: input.from.paths !== undefined,
        ...(input.position ? { position: input.position as Placement } : {}),
      };
    }
  }
}

function refusalOf(input: TreeToolInput, result: Extract<TreeResult, { ok: false }>) {
  return {
    isError: true as const,
    output: modelResult({
      command: input.command,
      status: result.status,
      payload: { path: result.path, message: result.message },
    }),
  };
}

export async function runTreeToolCommand(
  deps: ToolWiringDeps,
  call: ToolCall,
  input: TreeToolInput,
  ctx: ToolHandlerContext,
  key: ModelEditKey,
  settle: (effect: () => Promise<unknown>, writesAccountFiles?: boolean) => Promise<unknown>,
): Promise<unknown> {
  const command = commandOf(input);
  const paths = command.command === "move" ? [...command.from, command.path] : [command.path];
  if (
    paths.some((path) => {
      const address = parseToolAddress(path);
      return isReservedCommentPath(address?.path ?? path);
    })
  )
    return writeToolError(input.command, RESERVED_COMMENT_PATH_MESSAGE);
  if (
    paths.some((path) => {
      const address = parseToolAddress(path);
      return address?.mount.kind === "mount" && !visibleMountedPath(address.path);
    })
  )
    return writeToolError(input.command, "Path not found.", "document_not_found");
  const target = areaOfPath(command.path);
  if (!target || paths.some((path) => !areaOfPath(path)))
    return writeToolError(input.command, operationFailed(input.command, "invalid_uri"));

  const groups = new Map<boolean, { landing: string; from: string[] }>();
  if (command.command === "move") {
    const previous = await deps.documentSync.modelEdits().lookup(key);
    if (previous) return { modelEdit: previous };
    for (const from of command.from) {
      const source = areaOfPath(from);
      const leaf = source?.rest.replace(/\/$/, "").split("/").at(-1);
      // Only the Space root changes mode based on the arriving child's name.
      const landing = leaf && target.area === "." && !target.rest ? `/${leaf}` : command.path;
      const drafted = call.execution.draftId !== null && areaOfPath(landing)?.draftable === true;
      const group = groups.get(drafted);
      if (group) group.from.push(from);
      else groups.set(drafted, { landing, from: [from] });
    }
  }
  const plans: TreePlan[] = [];
  try {
    for (const { landing, from } of groups.size
      ? groups.values()
      : [{ landing: command.path, from: [] }]) {
      const scoped = command.command === "move" ? { ...command, from } : command;
      const plan = await prepareTreeWrite(deps, call, input, ctx, scoped, landing);
      if ("refused" in plan) return plan.refused;
      plans.push(plan);
    }
    return await settle(
      async () => {
        const outcomes = [];
        for (const plan of plans) outcomes.push(await plan.run());
        const first = outcomes[0];
        if (outcomes.length === 1)
          return "refused" in first
            ? first.refused
            : answerOf(input.command, first.payload, first.delta, first.instructionTargets);
        const done = outcomes.filter((result) => "payload" in result);
        if (!done.length && "refused" in first) return first.refused;
        const trees = done.flatMap(({ payload }) => (payload.tree ? [payload.tree] : []));
        const notMoved = outcomes.flatMap((result) =>
          "refused" in result ? result.notMoved : (result.payload.tree?.notMoved ?? []),
        );
        const total = (count: (tree: (typeof trees)[number]) => number | undefined) =>
          trees.reduce((sum, tree) => sum + (count(tree) ?? 0), 0);
        const restored = total((tree) => tree.restored);
        const copied = trees.flatMap((tree) => tree.copied ?? []);
        const leftOut = trees.flatMap((tree) => tree.leftOut ?? []);
        const concurrent = trees.flatMap((tree) => tree.concurrent ?? []);
        const write = done.findLast(({ payload }) => payload.write)?.payload.write;
        const destination = done[0]?.payload.destination;
        return answerOf(
          "move",
          {
            ...(done.every(({ payload }) => payload.destination === destination) && destination
              ? { destination, draftWork: done[0].payload.draftWork }
              : {}),
            ...(write ? { write } : {}),
            tree: {
              moved: {
                made: total((tree) => tree.moved?.made),
                of: total((tree) => tree.moved?.of),
              },
              ...(notMoved.length ? { notMoved } : {}),
              ...(restored ? { restored } : {}),
              ...(copied.length ? { copied } : {}),
              ...(leftOut.length ? { leftOut } : {}),
              ...(concurrent.length ? { concurrent } : {}),
              ...(trees.some((tree) => tree.firstDrafted) ? { firstDrafted: true } : {}),
            },
          },
          {
            whole: done.flatMap(({ delta }) => delta?.whole ?? []),
            names: done.flatMap(({ delta }) => delta?.names ?? []),
          },
          done.flatMap(({ instructionTargets }) => instructionTargets ?? []),
        );
      },
      paths.some((path) => parseToolAddress(path)?.mount.kind === "home"),
    );
  } finally {
    for (const plan of plans) await plan.release?.();
  }
}

type TreePlan = { run(): Promise<InList>; release?: () => Promise<void> };

async function prepareTreeWrite(
  deps: ToolWiringDeps,
  call: ToolCall,
  input: TreeToolInput,
  ctx: ToolHandlerContext,
  command: TreeCommand,
  landingPath: string,
): Promise<TreePlan | { refused: unknown }> {
  const placeOf = (path: string) => {
    const at = areaOfPath(path);
    if (!at) throw new Error("Unresolved tree write placement");
    const drafted = call.execution.draftId !== null && at.draftable;
    return { area: at.area, drafted, key: JSON.stringify([at.area, drafted]) };
  };
  const to = placeOf(landingPath);
  const located = new Map(
    command.command === "move" ? command.from.map((path) => [path, placeOf(path)]) : [],
  );
  const places = new Map<string, { path: string; area: string; target: FileTarget | null }>();
  places.set(to.key, { path: landingPath, area: to.area, target: null });
  const identities = new Map<string, string>();
  for (const [path, at] of located) {
    if (at && !places.has(at.key)) places.set(at.key, { path, area: at.area, target: null });
  }
  await Promise.all(
    [...places.values()].map(async (place) => {
      place.target = await threadContainerTarget(call.context.resolution, place.path);
    }),
  );
  if (command.command === "move" && places.size > 1) {
    const { accountId } = call.principal;
    await Promise.all(
      [...places.values()].map(async ({ area, target }) => {
        if (target?.kind !== "container") return;
        const mount =
          target.through &&
          (await deps.contextPorts.resolveSpaceMount(
            target.through.spaceId,
            accountId,
            target.through.alias,
          ));
        if (!target.through || mount?.authority.kind === "contextual")
          identities.set(area, JSON.stringify(target.owner));
      }),
    );
  }
  const list = (area: string) => identities.get(area) ?? area;
  const leaving =
    command.command === "move"
      ? command.from.filter((from) => {
          const at = located.get(from);
          return (
            (input.command === "move" && input.copy === true) ||
            at?.drafted !== to.drafted ||
            list(at.area) !== list(to.area)
          );
        })
      : [];
  const across = command.command === "move" && leaving.length > 0 ? command : undefined;
  const staying =
    command.command === "move" ? command.from.filter((from) => !leaving.includes(from)) : [];
  const localKeys = new Set([to.key, ...staying.map((path) => located.get(path)?.key)]);
  const roots = new Map<string, string>();
  const copyViews = new Map<string, FileGrant<"read">["destination"]>();
  const grants: FileGrant<"edit">[] = [];
  let destination: FileGrant<"edit">["destination"] | undefined;
  const copiedKeys = new Set(leaving.map((path) => located.get(path)?.key));
  for (const [key, { path, area, target }] of places) {
    if (!target) continue;
    if (copiedKeys.has(key)) {
      const granted = await deps.fileAccess.authorize(call.principal, target, "read");
      if (isFileAccessDenied(granted))
        return refused(fileAccessDeniedError(input.command, granted, path));
      copyViews.set(key, granted.destination);
    }
    if (!localKeys.has(key)) continue;
    const granted = await deps.fileAccess.authorize(call.principal, target, "edit");
    if (isFileAccessDenied(granted))
      return refused(fileAccessDeniedError(input.command, granted, path));
    grants.push(granted);
    if (key === to.key) destination = granted.destination;
    if (roots.has(area)) continue;
    const top = await call.context.port.readTree(area, {
      version: granted.destination.kind === "draft" ? "draft" : "live",
      read: (scope) => scope.root,
    });
    if (!top.ok)
      return refused(writeToolError(input.command, contextErrorMessage(input.command, top.error)));
    roots.set(area, top.value);
  }
  const drafted = destination?.kind === "draft";
  const area = to.area;
  const treePlaces = { area, roots, locate: areaOfPath };
  const local: TreeCommand = across ? { ...across, from: staying } : command;

  const shown = await shownNamesOf(ctx);
  const history = deps.documentSync.treeHistory();
  const firstDrafted =
    drafted && ctx.turnId ? !(await history.draftedInReply(ctx.turnId as TurnId)) : drafted;
  const origin = {
    type: "agent" as const,
    agentSlug: ctx.agentSlug,
    threadId: ctx.threadId,
    turnId: ctx.turnId,
  };
  const port = drafted
    ? call.context.port
    : contextPortForThread(deps.contextPorts, call.context.resolution, {
        destination: { kind: "live" },
      });
  let handle: string | undefined;

  const withinList = async (): Promise<InList> => {
    handle = undefined;
    const run = await runWithEditGrants(deps.fileAccess, grants, () =>
      port.treeCommand(area, {
        origin,
        drafted,
        make: (scope) => {
          const result = runTreeCommand(scope, treePlaces, shown, local);
          return { result, refused: !result.ok };
        },
        afterWrite: async (result, scope) => {
          if (!result.ok || result.made.length === 0) return;
          if (input.command === "delete" && result.deleted !== undefined) {
            const causes = new Set(result.made.map(({ record }) => record));
            const tree = await port.readTree(area, {
              version: drafted ? "draft" : "live",
              read: ({ writer, view }) => {
                const projection = writer.view(view);
                const touched = new Set(result.touched.map(({ node }) => node));
                for (const entry of projection.trash) {
                  if (!causes.has(entry.id)) continue;
                  for (const id of entry.cascade) {
                    const node = projection.nodes.get(id);
                    if (!node?.trashed || touched.has(id)) continue;
                    touched.add(id);
                    result.touched.push({
                      node: id,
                      kind: node.kind,
                      before: `${area === "." ? "" : area.replace(/\/$/, "")}${pathOf(projection, node)}${node.kind === "folder" ? "/" : ""}`,
                      after: null,
                    });
                    if (node.kind !== "folder") result.taken.push(id);
                  }
                }
              },
            });
            if (tree.ok) result.deleted = result.taken.length;
          }
          const recorded = await history.recordAgentTreeChange({
            subject: result.subject,
            nodes: result.touched.map((touched) => ({
              nodeId: touched.node,
              beforeAt: touched.before,
              afterAt: touched.after,
            })),
            records: result.made,
            op: input.command === "create" ? "create" : input.command,
            threadId: ctx.threadId as ThreadId,
            ...(ctx.turnId ? { turnId: ctx.turnId as TurnId } : {}),
            ...(ctx.responseIdentity ? { responseIdentity: ctx.responseIdentity } : {}),
            ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
            ...(scope.view.draft
              ? {
                  draftId: scope.view.draft as DraftId,
                }
              : {}),
            shownAt: areaOfPath(result.shownAt)?.uri ?? result.shownAt,
          });
          handle = recorded.handle;
        },
      }),
    );
    if (!run.ok)
      return refused(fileAccessDeniedError(input.command, firstRefusal(run.refusal), command.path));
    const done = run.value;
    if (!done.ok)
      return refused(writeToolError(input.command, contextErrorMessage(input.command, done.error)));
    const result = done.value;
    if (!result.ok)
      return { refused: refusalOf(input, result), notMoved: result.notMoved ?? [result.message] };

    const payload: Parameters<typeof modelResult>[0]["payload"] = {
      ...(command.command === "create" && result.made.length > 0 ? { created: true } : {}),
      ...(result.landed || (command.command === "move" && !command.many && result.made.length)
        ? { path: result.landedAt }
        : {}),
      ...(result.restored
        ? {
            message: result.moved
              ? `Restored ${result.restored} from Trash to ${result.landedAt}.`
              : `Restored ${areaOfPath(result.shownAt)?.uri ?? result.shownAt} from Trash to ${result.landedAt}.`,
          }
        : command.command === "move" && !command.many && result.made.length
          ? {
              message: `Moved ${areaOfPath(result.shownAt)?.uri ?? result.shownAt} to ${result.landedAt}.`,
            }
          : {}),
      ...(destination ? { destination: destination.kind } : {}),
      ...(destination?.kind === "draft" ? { draftWork: destination.ownerHandle ?? "/" } : {}),
      ...(handle ? { write: { id: handle } } : {}),
      tree: {
        ...(result.moved ? { moved: result.moved } : {}),
        ...(result.notMoved.length > 0 ? { notMoved: result.notMoved } : {}),
        ...(result.deleted !== undefined ? { deleted: result.deleted } : {}),
        ...(result.restored ? { restored: result.restored } : {}),
        ...(result.kept ? { kept: result.kept } : {}),
        ...(result.placedAtEnd ? { placedAtEnd: result.placedAtEnd } : {}),
        ...(result.already ? { already: result.already } : {}),
        ...(result.leftOut ? { leftOut: result.leftOut } : {}),
        ...(drafted && firstDrafted && result.made.length > 0
          ? { firstDrafted: true as const }
          : {}),
        ...(result.concurrent.length > 0 ? { concurrent: result.concurrent } : {}),
      },
    };
    const instructionTargets: InstructionTarget[] =
      command.command === "move"
        ? result.touched.flatMap((touched) =>
            touched.kind === "document" && touched.after
              ? [
                  {
                    documentId: touched.node as DocumentId,
                    uri: areaOfPath(touched.after)?.uri ?? touched.after,
                    marksSelfShown: false,
                  },
                ]
              : [],
          )
        : [];
    return {
      payload,
      delta: result.delta,
      ...(instructionTargets.length > 0 ? { instructionTargets } : {}),
    };
  };

  if (!across) return { run: withinList };

  const copies = await prepareCopies(
    call,
    ctx,
    { ...across, from: leaving },
    (path) => copyViews.get(located.get(path)?.key ?? ""),
    destination,
  );
  if ("refused" in copies) return copies;
  return {
    release: () => copies.copy?.release() ?? Promise.resolve(),
    async run() {
      const stayed = staying.length > 0 ? await withinList() : undefined;
      const copiedRun = await runWithEditGrants(deps.fileAccess, grants, () =>
        recordCopies(deps, call, ctx, port, copies, destination?.kind === "draft"),
      );
      if (!copiedRun.ok)
        return refused(
          fileAccessDeniedError(input.command, firstRefusal(copiedRun.refusal), across.path),
        );
      const copied = copiedRun.value;
      if ("refused" in copied) return { refused: copied.refused, notMoved: leaving };
      const notMoved = [
        ...(stayed === undefined
          ? []
          : "refused" in stayed
            ? stayed.notMoved
            : (stayed.payload.tree?.notMoved ?? [])),
        ...copied.notCopied,
      ];
      const kept = stayed && "payload" in stayed ? stayed : undefined;
      const moved = kept?.payload.tree?.moved?.made ?? (kept ? 1 : 0);
      if (moved === 0 && copied.landed.length === 0)
        return {
          refused: {
            isError: true,
            output: modelResult({
              command: "move",
              status: "invalid_write",
              payload: { tree: { notMoved } },
            }),
          },
          notMoved,
        };
      const handle = copied.handle ?? kept?.payload.write?.id;
      return {
        payload: {
          ...(kept?.payload ?? {}),
          ...(!across.many && copied.landed[0] ? { path: copied.landed[0].to } : {}),
          destination: destination?.kind ?? "live",
          ...(handle ? { write: { id: handle } } : {}),
          tree: {
            ...(kept?.payload.tree ?? {}),
            ...(across.many ? { moved: { made: moved, of: staying.length } } : {}),
            copied: copied.landed,
            ...(notMoved.length > 0 ? { notMoved } : {}),
          },
        },
        delta: {
          whole: [...(kept?.delta?.whole ?? []), ...(copied.names?.whole ?? [])],
          names: [...(kept?.delta?.names ?? []), ...(copied.names?.names ?? [])],
        },
        instructionTargets: [...(kept?.instructionTargets ?? []), ...copied.instructionTargets],
      };
    },
  };
}

type Payload = NonNullable<Parameters<typeof modelResult>[0]["payload"]>;

type InList =
  | { refused: unknown; notMoved: string[] }
  | {
      payload: Payload;
      delta: ShownDelta | undefined;
      instructionTargets?: InstructionTarget[];
    };

const refused = (answer: {
  output: { message?: string };
}): Extract<InList, { refused: unknown }> => ({
  refused: answer,
  notMoved: [answer.output.message ?? "not moved"],
});

function answerOf(
  command: TreeToolInput["command"],
  payload: Payload,
  delta: ShownDelta | undefined,
  instructionTargets?: InstructionTarget[],
) {
  return {
    output: modelResult({ command, status: "success", payload }),
    metadata: { treeWrite: true },
    evidence: { shown: [], ...namesEvidence(delta) },
    ...(instructionTargets && instructionTargets.length > 0 ? { instructionTargets } : {}),
  };
}
