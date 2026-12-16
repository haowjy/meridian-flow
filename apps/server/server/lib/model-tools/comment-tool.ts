import type { PublishedComment, WritingCommentThread } from "@meridian/contracts/comments";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { CommentActor } from "../../domains/comments/index.js";
import type { CommentToolInput, ToolHandler } from "../../domains/runtime/index.js";
import { isToolError, resolveToolCall, type ToolWiringDeps, toolError } from "./tool-context.js";

const SHORT_QUOTE_LIMIT = 80;

function shortQuote(quote: string | null): string | null {
  if (!quote) return null;
  const singleLine = quote.replace(/\s+/g, " ").trim();
  if (!singleLine) return null;
  return singleLine.length > SHORT_QUOTE_LIMIT
    ? `${singleLine.slice(0, SHORT_QUOTE_LIMIT)}…`
    : singleLine;
}

function renderThread(comment: WritingCommentThread | PublishedComment) {
  if (comment.source === "published")
    return `${comment.authorName} on ${comment.output} (${comment.status}, ${comment.id}):\n${comment.body}`;
  const passage =
    comment.quote && comment.lineNumber !== undefined && comment.lineText !== undefined
      ? [
          `Passage (line ${comment.lineNumber}): ${comment.quote}\nLine ${comment.lineNumber}: ${comment.lineText}`,
        ]
      : comment.quote
        ? [`Passage: ${comment.quote}`]
        : [];
  return [
    `${comment.author} (${comment.status}, ${comment.path}):\n${comment.body}`,
    ...passage,
    ...comment.replies.map((reply) => `${reply.author}: ${reply.body}`),
  ].join("\n\n");
}

export const createCommentHandler =
  (deps: ToolWiringDeps): ToolHandler =>
  async (raw, ctx) => {
    const input = raw as CommentToolInput;
    const { action, path, body } = input;
    if (action !== "list" && action !== "add" && !path)
      return toolError({ message: "Provide the .comments/ path or published comment ID as path." });
    if (action === "add" && !path)
      return toolError({ message: "Provide the document path to add a comment." });
    if ((action === "add" || action === "reply") && !body)
      return toolError({ message: "Provide the comment text as body." });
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
        threadId: ctx.threadId,
        ...(call.execution.aiWriteMode === "draft" ? { draftId: call.execution.draftId } : {}),
      },
    };
    const authorName = ctx.authorLabel || ctx.agentSlug || "Agent";
    const { comments } = deps;
    try {
      switch (action) {
        case "list": {
          const result = await comments.list(
            {
              ...scope,
              path,
              status: input.status,
            },
            true,
          );
          if (!result.comments.length) return "No comments match.";
          return result.comments
            .map((comment) => {
              if (comment.source !== "writing") {
                return `Published: ${comment.id} (${comment.status}, ${comment.output}, ${comment.authorName}): ${comment.body.slice(0, 200)}`;
              }
              const excerpt = shortQuote(comment.quote);
              const quoteSuffix = excerpt ? ` ["${excerpt}"]` : "";
              return `Writing: ${comment.path} (${comment.status}, ${comment.author})${quoteSuffix}: ${comment.preview}`;
            })
            .join("\n");
        }
        case "read": {
          const result = await comments.read({ ...scope, target: path as string }, true);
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
          const { comment } = result;
          return result.passageNotFound
            ? `The passage wasn't found in the text. Added a comment on the whole document at ${comment.path}.`
            : `Added a comment at ${comment.path}.`;
        }
        case "reply": {
          const { comment } = await comments.reply({
            ...scope,
            target: path as string,
            body: body as string,
            authorName,
          });
          return `Replied to ${comment.path}.`;
        }
        case "resolve":
        case "reopen": {
          const { comment } = await comments.setStatus(
            {
              ...scope,
              target: path as string,
              status: action === "resolve" ? "resolved" : "open",
            },
            action === "resolve",
          );
          const ref = comment.source === "writing" ? comment.path : comment.id;
          return action === "resolve" ? `Resolved comment ${ref}.` : `Reopened comment ${ref}.`;
        }
        case "delete":
          await comments.remove({ ...scope, target: path as string });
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
