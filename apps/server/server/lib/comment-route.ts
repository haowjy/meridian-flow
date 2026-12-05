import type { ProjectId } from "@meridian/contracts/runtime";
import { assertBodySize, createError, getQuery, type H3Event, readBody } from "nitro/h3";
import type { z } from "zod";
import { requireAppUser } from "./auth-gate.js";
import { sharingId } from "./space-sharing-route.js";

export async function commentRoute(event: H3Event) {
  const { app, user } = await requireAppUser(event);
  const name = user.name?.trim();
  return {
    comments: app.comments,
    scope: { projectId: sharingId(event, "projectId") as ProjectId, userId: user.userId },
    author: {
      authorName: name && name !== user.externalId && name !== user.userId ? name : "Writer",
      authorUserId: user.userId,
    },
  };
}

export function commentQuery<S extends z.ZodType>(event: H3Event, schema: S): z.output<S> {
  const result = schema.safeParse(getQuery(event));
  if (!result.success) throw createError({ statusCode: 400, message: "Invalid comment query" });
  return result.data;
}

export async function commentBody<S extends z.ZodType>(
  event: H3Event,
  schema: S,
): Promise<z.output<S>> {
  assertBodySize(event, 1024 * 1024);
  const result = schema.safeParse(await readBody(event));
  if (!result.success) throw createError({ statusCode: 400, message: "Invalid comment request" });
  return result.data;
}
