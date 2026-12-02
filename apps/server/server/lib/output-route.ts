import { isIP } from "node:net";
import { Readable } from "node:stream";
import { createOutputCommentInput } from "@meridian/contracts/outputs";
import {
  assertBodySize,
  createError,
  getRequestIP,
  getRouterParam,
  type H3Event,
  readBody,
  sendStream,
  setHeader,
} from "nitro/h3";
import type { z } from "zod";
import {
  OUTPUT_COMMENT_ANCHOR_BYTES,
  OUTPUT_COMMENT_BODY_BYTES,
  outputNotFound,
} from "../domains/outputs/index.js";
import { getApp } from "./app.js";
import { requireAppUser, resolveAppUserFromRequest } from "./auth-gate.js";
import { env } from "./env.js";
import { limitOutputCommentIp, limitOutputCommentToken } from "./rate-limit.js";
import { sharingId } from "./space-sharing-route.js";

export async function authorOutputScope(event: H3Event) {
  const { app, user } = await requireAppUser(event);
  return {
    outputs: app.outputs,
    scope: { spaceId: sharingId(event, "projectId"), actor: user.userId },
  };
}

export async function authorTargetScope(event: H3Event) {
  const { outputs, scope } = await authorOutputScope(event);
  return { outputs, scope: { ...scope, outputId: sharingId(event, "outputId") } };
}

export async function outputBody<S extends z.ZodType>(event: H3Event, schema: S) {
  const parsed = schema.safeParse(await readBody(event));
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid output request" });
  return parsed.data;
}

export function readerCredential(event: H3Event) {
  setHeader(event, "Cache-Control", "private, no-store");
  setHeader(event, "Referrer-Policy", "no-referrer");
  event.res.errHeaders.set("Cache-Control", "private, no-store");
  return getRouterParam(event, "slugOrToken") ?? outputNotFound();
}

export function readerItemKey(event: H3Event) {
  return getRouterParam(event, "itemKey", { decode: true }) ?? outputNotFound();
}

export async function serveOutputAsset(event: H3Event) {
  const credential = readerCredential(event);
  const { outputs, objectStore } = await getApp();
  const { snapshot } = await outputs.publication.resolve(credential);
  const item = await outputs.publication.item(snapshot.id, readerItemKey(event), "asset");
  if (item.storageKey === null) throw new Error("Snapshot asset has no storage key");
  const result = await objectStore.getStream(item.storageKey);
  if (!result.ok) {
    if (result.error.code === "not_found") return outputNotFound();
    throw createError({ statusCode: 502, message: "Could not read this asset" });
  }
  setHeader(event, "Content-Type", result.value.mimeType);
  setHeader(event, "Content-Length", String(result.value.sizeBytes));
  setHeader(event, "X-Content-Type-Options", "nosniff");
  setHeader(event, "Content-Security-Policy", "sandbox");
  return sendStream(event, Readable.toWeb(result.value.stream) as unknown as ReadableStream);
}

function commentClientIp(event: H3Event) {
  // Only ingress can reach the deployed server. It overwrites this with Cloudflare's address.
  const edgeIp = env.APP_ENV === "dev" ? null : event.req.headers.get("x-meridian-client-ip");
  return edgeIp && isIP(edgeIp) ? edgeIp : getRequestIP(event);
}

export async function readOutputComments(event: H3Event) {
  const credential = readerCredential(event);
  limitOutputCommentIp("list", commentClientIp(event));
  const { outputs } = await getApp();
  const published = await outputs.publication.resolve(credential);
  limitOutputCommentToken("list", published.token?.id);
  return { comments: await outputs.comments.listPublic(published) };
}

export async function postOutputComment(event: H3Event) {
  const credential = readerCredential(event);
  limitOutputCommentIp("create", commentClientIp(event));
  const { outputs } = await getApp();
  const published = await outputs.publication.resolve(credential);
  limitOutputCommentToken("create", published.token?.id);
  outputs.comments.ensureEnabled(published);
  // JSON escapes can occupy six bytes for every byte in decoded strings.
  assertBodySize(event, (OUTPUT_COMMENT_BODY_BYTES + OUTPUT_COMMENT_ANCHOR_BYTES) * 6 + 4096);
  const input = await outputBody(event, createOutputCommentInput);
  const signedIn = await resolveAppUserFromRequest(event.req);
  const user = signedIn?.user;
  return {
    comment: await outputs.comments.createPublic(
      credential,
      published,
      input,
      user ? { userId: user.userId, name: user.name ?? "" } : null,
    ),
  };
}
