import { createError, getRouterParam, type H3Event, readBody } from "nitro/h3";
import type { z } from "zod";
import { parseRequestId } from "../shared/uuid.js";
import { requireAppUser } from "./auth-gate.js";

export function sharingId(event: H3Event, name: string): string {
  const id = parseRequestId(getRouterParam(event, name) ?? "");
  if (!id) throw createError({ statusCode: 400, message: `Invalid ${name}` });
  return id;
}

export async function sharingScope(event: H3Event) {
  const { app, user } = await requireAppUser(event);
  return {
    sharing: app.spaceSharing,
    wake: app.projectWakeHub,
    actor: user.userId,
    spaceId: sharingId(event, "projectId"),
  };
}

export async function sharingBody<S extends z.ZodType>(
  event: H3Event,
  schema: S,
): Promise<z.output<S>> {
  const body = schema.safeParse(await readBody(event));
  if (!body.success) throw createError({ statusCode: 400, message: "Invalid sharing request" });
  return body.data;
}
