import type { ScratchOwnerId } from "@meridian/contracts";
import { mountMode } from "@meridian/contracts/address";
import type { CopyContextEntriesResult } from "@meridian/contracts/protocol";
import { sourceMount } from "@meridian/contracts/protocol";
import { Err, Ok, type Result } from "../../../shared/result.js";
import type { ContextSchemeAdapter } from "../ports/context-adapter.js";
import type { ContextCommandTransaction } from "../ports/context-command-transaction.js";
import type {
  ContextCopyPlanRequest,
  ContextCopyRequest,
  ContextError,
  ContextScheme,
  CopySourceView,
  PreparedContextCopy,
} from "../ports/context-port.js";
import {
  type ContextCopyCommandDeps,
  type ContextCopyInput,
  type CopyDestinationHandoff,
  type CopySourceHandoff,
  createContextCopyCommand,
  receiptCommand,
} from "./copy-command.js";
import type { CopyCommands } from "./copy-commands.js";

export interface CopyEnd {
  adapter: ContextSchemeAdapter;
  canonical: string;
  path: string;
  workScopeId: string | null;
  scratchOwner?: ScratchOwnerId;
}

export interface ContextCopyPortDeps {
  copy: ContextCopyCommandDeps | undefined;
  commands: CopyCommands | undefined;
  commandTransaction: ContextCommandTransaction | undefined;
  resolveIdentityDestination: (
    parent: { folderId: string; createFolders?: readonly string[] },
    options: {
      authorize?: (uri: string) => Promise<boolean>;
      view?: CopySourceView;
    },
  ) => Promise<Result<CopyEnd, ContextError>>;
  resolve(uri: string): Promise<Result<CopyEnd, ContextError>>;
}

const inFlight = new Map<string, Promise<void>>();

function tryHoldOperation(operationId: string): (() => void) | null {
  if (inFlight.has(operationId)) return null;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  inFlight.set(operationId, held);
  return () => {
    inFlight.delete(operationId);
    release();
  };
}

async function holdOperation(operationId: string): Promise<() => void> {
  for (;;) {
    const release = tryHoldOperation(operationId);
    if (release) return release;
    await inFlight.get(operationId);
  }
}

export function createContextCopyPort(deps: ContextCopyPortDeps) {
  const handoff = (
    end: CopyEnd,
    folder: { folderId: string; createFolders?: readonly string[] } | null,
    draft?: ContextCopyRequest["destinationDraft"],
  ): CopyDestinationHandoff | null => {
    const { name, copy, capabilities, mountedMode, projectId } = end.adapter;
    const scheme = name as ContextScheme;
    return copy && capabilities.writable
      ? {
          uri: end.canonical,
          copy,
          scheme,
          ...(projectId ? { projectId } : {}),
          dir: end.path.split("/").filter(Boolean),
          workScopeId: scheme === "scratch" ? end.workScopeId : null,
          ...(end.scratchOwner ? { scratchOwner: end.scratchOwner } : {}),
          draft:
            mountedMode !== "read" &&
            mountMode({ mount: sourceMount(scheme), path: end.path }) === "draftable"
              ? (draft ?? null)
              : null,
          ...(folder
            ? { parent: { folderId: folder.folderId, createFolders: folder.createFolders ?? [] } }
            : {}),
        }
      : null;
  };

  async function leftOutForMissingFolder(
    request: ContextCopyRequest,
  ): Promise<Result<CopyContextEntriesResult, ContextError>> {
    if (!deps.commands) {
      return Err({
        code: "invalid_operation",
        uri: request.destinationUri,
        message: "Copy is not available here",
      });
    }
    const command = receiptCommand(
      request.sources.map((source) => ({ ...source, view: source.view ?? { kind: "live" } })),
      request.destinationUri,
      request,
    );
    return deps.commands.execute(request.operationId, command, request.destinationUri, async () =>
      Ok({
        status: "copied",
        entries: [],
        folders: [],
        settled: [
          { rule: "left_out", items: request.sources.map((source) => source.uri), why: "purged" },
        ],
      }),
    );
  }

  async function copy(
    request: ContextCopyRequest,
  ): Promise<Result<CopyContextEntriesResult, ContextError>> {
    const { commands, copy } = deps;
    if (!commands || !copy) return unavailable(request.destinationUri);
    const input = await resolveCopy(request);
    if (!input.ok) return input;
    const { operationId } = request;
    let replay = await commands.lookup(operationId);
    const release = replay ? null : await holdOperation(operationId);
    try {
      replay ??= await commands.lookup(operationId);
      const prepared = replay
        ? null
        : await createContextCopyCommand(copy).prepareCopy(input.value);
      try {
        return await commands.execute(
          operationId,
          receiptCommand(input.value.sources, input.value.destination.uri, request),
          input.value.destination.uri,
          () => {
            if (!prepared)
              throw new Error("A stored receipt vanished between its lookup and its use");
            return prepared.ok ? prepared.value.write() : Promise.resolve(prepared);
          },
        );
      } finally {
        if (prepared?.ok) await prepared.value.release();
      }
    } finally {
      release?.();
    }
  }

  const unavailable = (uri: string) =>
    Err({ code: "invalid_operation" as const, uri, message: "Copy is not available here" });

  async function prepareCopy(
    request: ContextCopyPlanRequest,
  ): Promise<Result<PreparedContextCopy, ContextError>> {
    if (!deps.copy) return unavailable(request.destinationUri);
    const input = await resolveCopy(request);
    return input.ok ? createContextCopyCommand(deps.copy).prepareCopy(input.value) : input;
  }

  async function resolveCopy(
    request: ContextCopyPlanRequest,
  ): Promise<Result<ContextCopyInput, ContextError>> {
    const { commandTransaction } = deps;
    if (!commandTransaction) return unavailable(request.destinationUri);
    const sources: CopySourceHandoff[] = [];
    for (const source of request.sources) {
      const resolved = await deps.resolve(source.uri);
      if (!resolved.ok) return resolved;
      const { adapter, canonical, path } = resolved.value;
      const copy = adapter.copySource ?? adapter.copy;
      if (!copy) {
        return Err({
          code: "invalid_operation",
          uri: canonical,
          message: "This source cannot be copied",
        });
      }
      sources.push({
        uri: canonical,
        copy,
        path,
        view: source.view ?? { kind: "live" },
        expected: source.expected,
        ...(source.copyId ? { copyId: source.copyId } : {}),
      });
    }

    const destination = await deps.resolve(request.destinationUri);
    if (!destination.ok) return destination;
    const parent = request.destinationParent;
    const folderParent = parent?.kind === "folder" ? parent : null;
    const destinationHandoff = handoff(destination.value, folderParent, request.destinationDraft);
    if (!destinationHandoff) {
      return Err({
        code: "invalid_operation",
        uri: destination.value.canonical,
        message: "This destination cannot take a copy",
      });
    }

    return Ok({
      commandTransaction,
      ...(request.position ? { position: request.position } : {}),
      sources,
      destination: destinationHandoff,
      ...(folderParent
        ? {
            resolveDestination: async (): Promise<Result<CopyDestinationHandoff, ContextError>> => {
              const target = await deps.resolveIdentityDestination(folderParent, {
                ...(destinationHandoff.draft
                  ? { view: { kind: "draft" as const, draft: destinationHandoff.draft.draftId } }
                  : {}),
                ...(request.authorizeDestination
                  ? { authorize: request.authorizeDestination }
                  : {}),
              });
              if (!target.ok) return target;
              const current = handoff(target.value, folderParent, request.destinationDraft);
              return current
                ? Ok(current)
                : Err({
                    code: "invalid_operation",
                    uri: target.value.canonical,
                    message: "This destination cannot take a copy",
                  });
            },
          }
        : {}),
    });
  }

  return { copy, prepareCopy, leftOutForMissingFolder };
}
