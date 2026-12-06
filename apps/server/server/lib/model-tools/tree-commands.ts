import type { DocumentToolCommand } from "@meridian/agent-edit/integration";
import { modelResult } from "@meridian/agent-edit/integration";
import type { DraftId, ThreadId, TurnId } from "@meridian/contracts";
import {
  isReservedCommentPath,
  parseToolAddress,
  visibleMountedPath,
} from "@meridian/contracts/address";
import type { ModelEditKey } from "@meridian/contracts/drafts";
import { contextPortForThread } from "../../domains/context/index.js";
import type { ShownDelta } from "../../domains/context/tree-commands/names-shown.js";
import {
  type Placement,
  runTreeCommand,
  type TreeCommand,
  type TreeResult,
} from "../../domains/context/tree-commands/tree-commands.js";
import {
  type FileGrant,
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
  const located = paths.map((path) => areaOfPath(path));
  const areas = [...new Set(located.map((place) => place?.area))];
  if (areas.some((area) => area === undefined))
    return writeToolError(input.command, operationFailed(input.command, "invalid_uri"));
  const primary = areaOfPath(command.path)?.area as string;
  const targets = new Map(
    await Promise.all(
      (areas as string[]).map(
        async (area) => [area, await threadContainerTarget(call.context.resolution, area)] as const,
      ),
    ),
  );
  const lists = new Map<string, string>();
  if (command.command === "move" && areas.length > 1) {
    const { accountId } = call.principal;
    await Promise.all(
      [...targets].map(async ([area, target]) => {
        if (target?.kind !== "container") return;
        const mount =
          target.through &&
          (await deps.contextPorts.resolveSpaceMount(
            target.through.spaceId,
            accountId,
            target.through.alias,
          ));
        if (!target.through || mount?.authority.kind === "contextual")
          lists.set(area, JSON.stringify(target.owner));
      }),
    );
  }
  const list = (area: string) => lists.get(area) ?? area;
  const leaving =
    command.command === "move"
      ? command.from.filter(
          (from) =>
            (input.command === "move" && input.copy === true) ||
            list(areaOfPath(from)?.area ?? primary) !== list(primary),
        )
      : [];
  const across = command.command === "move" && leaving.length > 0 ? command : undefined;
  if (across) {
    const outcome = await deps.documentSync.modelEdits().lookup(key);
    if (outcome) return { modelEdit: outcome };
  }
  const staying = across ? across.from.filter((from) => !leaving.includes(from)) : [];
  const localAreas = new Set(
    across ? [primary, ...staying.map((path) => areaOfPath(path)?.area)] : areas,
  );
  const sourceAreas = new Set(leaving.map((path) => areaOfPath(path)?.area));
  const roots = new Map<string, string>();
  const copyViews = new Map<string, FileGrant<"read">["destination"]>();
  const grants: FileGrant<"edit">[] = [];
  let primaryDestination: FileGrant<"edit">["destination"] | undefined;
  for (const area of areas as string[]) {
    const path = paths.find((candidate) => areaOfPath(candidate)?.area === area) as string;
    const target = targets.get(area);
    if (!target) continue;
    if (sourceAreas.has(area)) {
      const granted = await deps.fileAccess.authorize(call.principal, target, "read");
      if (isFileAccessDenied(granted)) return fileAccessDeniedError(input.command, granted, path);
      copyViews.set(area, granted.destination);
    }
    if (!localAreas.has(area)) continue;
    const granted = await deps.fileAccess.authorize(call.principal, target, "edit");
    if (isFileAccessDenied(granted)) return fileAccessDeniedError(input.command, granted, path);
    grants.push(granted);
    if (area === primary) primaryDestination = granted.destination;
  }
  for (const area of localAreas) {
    if (!area) continue;
    const top = await call.context.port.readTree(area, { read: (scope) => scope.root });
    if (!top.ok)
      return writeToolError(input.command, contextErrorMessage(input.command, top.error));
    roots.set(area, top.value);
  }
  const destination = primaryDestination;
  const drafted = destination?.kind === "draft";
  const area = primary;
  const places = { area, roots, locate: (path: string) => areaOfPath(path) };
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
          const result = runTreeCommand(scope, places, shown, local);
          return { result, refused: !result.ok };
        },
        afterWrite: async (result, scope) => {
          if (!result.ok || result.made.length === 0) return;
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
      return refused(
        fileAccessDeniedError(input.command, firstRefusal(run.refusal), paths[0] as string),
      );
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
    return { payload, delta: result.delta };
  };

  if (!across)
    return settle(async () => {
      const only = await withinList();
      return "refused" in only ? only.refused : answerOf(input.command, only.payload, only.delta);
    }, parseToolAddress(area)?.mount.kind === "home");

  const copies = await prepareCopies(
    call,
    ctx,
    { ...across, from: leaving },
    copyViews,
    destination,
  );
  if ("refused" in copies) return copies.refused;
  try {
    return await settle(
      async () => {
        const stayed = staying.length > 0 ? await withinList() : undefined;
        const copiedRun = await runWithEditGrants(deps.fileAccess, grants, () =>
          recordCopies(deps, call, ctx, port, copies, primaryDestination?.kind === "draft"),
        );
        if (!copiedRun.ok)
          return fileAccessDeniedError(input.command, firstRefusal(copiedRun.refusal), across.path);
        const copied = copiedRun.value;
        if ("refused" in copied) return copied.refused;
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
            isError: true,
            output: modelResult({
              command: "move",
              status: "invalid_write",
              payload: { tree: { notMoved } },
            }),
          };
        const handle = copied.handle ?? kept?.payload.write?.id;
        return answerOf(
          "move",
          {
            ...(kept?.payload ?? {}),
            ...(!across.many && copied.landed[0] ? { path: copied.landed[0].to } : {}),
            destination: primaryDestination?.kind ?? "live",
            ...(handle ? { write: { id: handle } } : {}),
            tree: {
              ...(kept?.payload.tree ?? {}),
              ...(across.many ? { moved: { made: moved, of: staying.length } } : {}),
              copied: copied.landed,
              ...(notMoved.length > 0 ? { notMoved } : {}),
            },
          },
          {
            whole: [...(kept?.delta?.whole ?? []), ...(copied.names?.whole ?? [])],
            names: [...(kept?.delta?.names ?? []), ...(copied.names?.names ?? [])],
          },
        );
      },
      paths.some((path) => parseToolAddress(path)?.mount.kind === "home"),
    );
  } finally {
    await copies.copy?.release();
  }
}

type Payload = NonNullable<Parameters<typeof modelResult>[0]["payload"]>;

type InList =
  | { refused: unknown; notMoved: string[] }
  | { payload: Payload; delta: ShownDelta | undefined };

const refused = (answer: { output: { message?: string } }): InList => ({
  refused: answer,
  notMoved: [answer.output.message ?? "not moved"],
});

function answerOf(
  command: TreeToolInput["command"],
  payload: Payload,
  delta: ShownDelta | undefined,
) {
  return {
    output: modelResult({ command, status: "success", payload }),
    metadata: { treeWrite: true },
    evidence: { shown: [], ...namesEvidence(delta) },
  };
}
