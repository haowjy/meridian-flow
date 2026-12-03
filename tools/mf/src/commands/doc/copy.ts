import { randomUUID } from "node:crypto";
import {
  apiProjectContextCopyPath,
  type ContextSiblingPosition,
  type CopyContextEntrySource,
  type CopyContextEntryView,
  copyContextEntriesResultSchema,
} from "@meridian/contracts/protocol";
import { CliError, usageError } from "../../core/cli-error";
import { type CommandSpec, stringOption } from "../../core/command";
import { jsonResponse } from "../../core/session";
import { resolveProjectId, resolveWork } from "../project/resolve";
import { lookupPath, Trees } from "./tree-address";
import { PROJECT_OPTION, type ResolvedUri, resolveDocument, resolveUri } from "./uri";

export const docCopyCommand: CommandSpec = {
  path: ["doc", "copy"],
  summary: "Copy documents or folders into one folder (one atomic server command)",
  args: "<source-uri...>",
  route: "POST /api/projects/:projectId/context/copy",
  options: {
    ...PROJECT_OPTION,
    to: {
      type: "string",
      description:
        "Destination folder path (required), e.g. manuscript/Act 2 or .meridian/works/w3/scratch/",
    },
    position: {
      type: "string",
      description: "Where the first copy lands: start, end (default), before:<id>, after:<id>",
    },
    "draft-work": {
      type: "string",
      description:
        "Read each source in this Work's draft view, using live content where no draft exists",
    },
  },
  examples: [
    './mf doc copy "manuscript/Act 1" --to kb/',
    './mf doc copy "manuscript/Chapter 1" "manuscript/Chapter 2" --to "manuscript/Act 2"',
    './mf doc copy ".meridian/chats/c12/uploads/cover.png" --to manuscript/Images',
    './mf doc copy "manuscript/Chapter 3" --to ".meridian/works/w3/scratch/" --draft-work w3',
  ],
  async run(ctx) {
    const session = await ctx.session();
    const projectId = await resolveProjectId(session, stringOption(ctx, "project"));
    const to = stringOption(ctx, "to");
    if (!to) throw usageError("--to <folder-uri> is required");

    const draftWork = stringOption(ctx, "draft-work");
    const drafting =
      draftWork === undefined ? null : await resolveWork(session, projectId, draftWork);
    if (drafting && !drafting.draftId) throw usageError(`Work ${draftWork} names no draft`);
    const view: CopyContextEntryView | undefined = drafting?.draftId
      ? { kind: "draft", draft: drafting.draftId }
      : undefined;

    if (ctx.positionals.length === 0) throw usageError("Name at least one source URI");
    const sources: CopyContextEntrySource[] = [];
    const trees = new Trees(session, projectId);
    try {
      for (const raw of ctx.positionals) {
        const target = await resolveUri(session, projectId, raw);
        const sourceView =
          target.scheme === "space" && (target.spaceMount?.writable ?? true) ? view : undefined;
        const upload =
          target.scheme === "uploads" ? await resolveDocument(session, projectId, target) : null;
        sources.push({
          scheme: target.scheme,
          ...(target.mount.kind === "mount" ? { mountAlias: target.mount.alias } : {}),
          path: upload ? upload.entry.path.join("/") : target.path,
          expected: upload
            ? { kind: "file", nodeId: upload.documentId }
            : await sourceIdentity(trees, target, sourceView),
          ...(target.workId ? { workId: target.workId } : {}),
          ...(target.rootThreadId ? { rootThreadId: target.rootThreadId } : {}),
          ...(target.chatRef ? { chatRef: target.chatRef } : {}),
          ...(sourceView ? { view: sourceView } : {}),
        });
      }
    } finally {
      await trees.close();
    }

    const destination = await resolveUri(
      session,
      projectId,
      to,
      stringOption(ctx, "work"),
      stringOption(ctx, "chat"),
      { allowRoot: true },
    );
    const position = stringOption(ctx, "position");
    const result = await session.request(
      "POST",
      apiProjectContextCopyPath(projectId),
      {
        operationId: randomUUID(),
        sources,
        destinationScheme: destination.scheme,
        ...(destination.mount.kind === "mount"
          ? { destinationMountAlias: destination.mount.alias }
          : {}),
        destinationFolderPath: destination.path,
        ...(destination.workId ? { destinationWorkId: destination.workId } : {}),
        ...(destination.rootThreadId ? { destinationRootThreadId: destination.rootThreadId } : {}),
        ...(position ? { position: parsePosition(position) } : {}),
      },
      { decode: jsonResponse(copyContextEntriesResultSchema) },
    );
    ctx.out.result(result, (value) =>
      value.entries
        .map(
          (entry) =>
            `copied ${entry.kind === "folder" ? "folder" : "file"} ${entry.path} (${entry.id})`,
        )
        .join("\n"),
    );
    return undefined;
  },
};

async function sourceIdentity(
  trees: Trees,
  target: ResolvedUri,
  view: CopyContextEntryView | undefined,
): Promise<{ kind: "file" | "folder"; nodeId: string }> {
  const { list } = await trees.at(target);
  const { node } = lookupPath(
    list.replay(view?.kind === "draft" ? { draft: view.draft } : undefined),
    target,
  );
  if (!node)
    throw new CliError("not_found", `Nothing at ${target.uri} to copy`, {
      hint: "A source is a document or a folder. Check it with `./mf doc read`.",
    });
  return { kind: node.kind === "folder" ? "folder" : "file", nodeId: node.id };
}

function parsePosition(raw: string): ContextSiblingPosition {
  if (raw === "start" || raw === "end") return { kind: raw };
  const [kind, siblingId] = raw.split(":", 2);
  if ((kind === "before" || kind === "after") && siblingId) return { kind, siblingId };
  throw usageError("--position takes start, end, before:<id> or after:<id>");
}
