import type { PublishedComment, WritingCommentThread } from "@meridian/contracts/comments";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { CommentActor } from "../../domains/comments/index.js";
import type { CommentToolInput, ToolHandler } from "../../domains/runtime/index.js";
import { isToolError, resolveToolCall, type ToolWiringDeps, toolError } from "./tool-context.js";

function renderThread(comment: WritingCommentThread | PublishedComment) {
  if (comment.source === "published")
    return `${comment.authorName} on ${comment.output} (${comment.status}, ${comment.id}):\n${comment.body}`;
  return [
    `${comment.author} (${comment.status}, ${comment.path}):\n${comment.body}`,
    ...(comment.passage ? [`Passage: ${comment.passage}`] : []),
    ...comment.replies.map((reply) => `${reply.author}: ${reply.body}`),
  ].join("\n\n");
}

export const createCommentHandler =
  (deps: ToolWiringDeps): ToolHandler =>
  async (raw, ctx) => {
    const input = raw as CommentToolInput;
    const { action, path, body, source } = input;
    const target = input.target ?? path;
    if (source === "published" && !["list", "read", "resolve"].includes(action))
      return toolError({
        message:
          "Published comments support list, read, and resolve. Posting replies and other changes to published comments are not supported in v1.",
      });
    if (action !== "list" && action !== "add" && !target)
      return toolError({ message: "Provide the comment ID or .comments/ path as target." });
    if (action === "add" && !path)
      return toolError({ message: "Provide the document path to add a comment." });
    if ((action === "add" || action === "reply") && !body)
      return toolError({ message: "Provide the comment text as body." });
    if (source === "all" && !["list", "read", "resolve"].includes(action))
      return toolError({ message: "Use source: writing to change writing comments." });

    const call = await resolveToolCall(deps, "Comment", ctx);
    if (isToolError(call)) return call;
    const principal = call.principal;
    if (!principal.agent) throw new Error("Comment tool has no Agent principal");
    if (
      action !== "list" &&
      action !== "read" &&
      (await deps.readChainPermission(ctx.threadId as ThreadId)) !== "edit"
    )
      return toolError({ message: "Read-only Agents cannot change comments." });
    const scope: CommentActor = {
      projectId: principal.agent.projectId,
      userId: principal.accountId,
      agent: {
        principal,
        turnId: ctx.turnId,
        ...(source !== "published" && call.execution.aiWriteMode === "draft"
          ? { draftId: call.execution.draftId }
          : {}),
      },
    };
    const authorName = ctx.agentSlug || "Agent";
    const { comments } = deps;
    try {
      switch (action) {
        case "list": {
          const result = await comments.list({
            ...scope,
            path,
            status: input.status,
            source,
            output: input.output,
          });
          if (!result.comments.length) return "No comments match.";
          return result.comments
            .map((comment) =>
              comment.source === "writing"
                ? `${comment.path} (${comment.status}, ${comment.author}): ${comment.preview}`
                : `${comment.id} (${comment.status}, ${comment.output}, ${comment.authorName}): ${comment.body.slice(0, 200)}`,
            )
            .join("\n");
        }
        case "read": {
          const result = await comments.read({ ...scope, target: target as string, source });
          return renderThread(result.comment);
        }
        case "add": {
          const result = await comments.add({
            ...scope,
            path,
            passage: input.passage,
            body: body as string,
            tags: input.tags,
            authorName,
          });
          if (result.kind === "created")
            return `Added a ${result.comment.attachment === "doc-level" ? "document-level comment" : "comment"} at ${result.comment.path}.`;
          const { comment } = await comments.reply({
            ...scope,
            target: result.commentDocumentId,
            body: body as string,
            authorName,
          });
          return `Replied to the existing comment at ${comment.path}.`;
        }
        case "reply": {
          const { comment } = await comments.reply({
            ...scope,
            target: target as string,
            body: body as string,
            authorName,
          });
          return `Replied to ${comment.path}.`;
        }
        case "resolve":
        case "reopen": {
          const { comment } = await comments.setStatus({
            ...scope,
            target: target as string,
            status: action === "resolve" ? "resolved" : "open",
            source,
          });
          const ref = comment.source === "writing" ? comment.path : comment.id;
          return action === "resolve" ? `Resolved comment ${ref}.` : `Reopened comment ${ref}.`;
        }
        case "delete":
          await comments.remove({ ...scope, target: target as string });
          return "Sent the comment to Trash.";
      }
    } catch (error) {
      if (
        error instanceof Error &&
        "statusCode" in error &&
        [400, 403, 404].includes(Number(error.statusCode))
      )
        return toolError({ message: error.message });
      throw error;
    }
  };
