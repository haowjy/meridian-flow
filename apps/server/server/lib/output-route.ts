import { isIP } from "node:net";
import { Readable } from "node:stream";
import {
  createOutputCommentInput,
  PLAY_SESSION_STATE_BYTES,
  type PlaySessionKind,
  playSessionStatePayload,
  roleplayTurnRequest,
} from "@meridian/contracts/outputs";
import {
  assertBodySize,
  createError,
  getQuery,
  getRequestIP,
  getRouterParam,
  type H3Event,
  readBody,
  sendStream,
  setHeader,
  setResponseStatus,
} from "nitro/h3";
import type { z } from "zod";
import {
  hashOutputToken,
  OUTPUT_COMMENT_ANCHOR_BYTES,
  OUTPUT_COMMENT_BODY_BYTES,
  outputNotFound,
  playTokenPattern,
} from "../domains/outputs/index.js";
import { getApp } from "./app.js";
import { attachmentDisposition } from "./attachment-disposition.js";
import { requireAppUser, resolveAppUserFromRequest } from "./auth-gate.js";
import { env } from "./env.js";
import {
  limitOutputCommentIp,
  limitOutputCommentToken,
  limitOutputPlay,
  type PlayAction,
} from "./rate-limit.js";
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

export function readerSnapshotId(event: H3Event) {
  const { snapshotId } = getQuery(event);
  if (snapshotId === undefined) return undefined;
  return typeof snapshotId === "string" ? snapshotId : outputNotFound();
}

export async function serveOutputAsset(event: H3Event) {
  const credential = readerCredential(event);
  const { outputs, objectStore } = await getApp();
  const { snapshot } = await outputs.publication.resolve(credential, readerSnapshotId(event));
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

function readerClientIp(event: H3Event) {
  // Only ingress can reach the deployed server. It overwrites this with Cloudflare's address.
  const edgeIp = env.APP_ENV === "dev" ? null : event.req.headers.get("x-meridian-client-ip");
  return edgeIp && isIP(edgeIp) ? edgeIp : getRequestIP(event);
}

export async function readOutputComments(event: H3Event) {
  const credential = readerCredential(event);
  limitOutputCommentIp("list", readerClientIp(event));
  const { outputs } = await getApp();
  const published = await outputs.publication.resolve(credential);
  limitOutputCommentToken("list", published.token?.id);
  return { comments: await outputs.comments.listPublic(published) };
}

export async function postOutputComment(event: H3Event) {
  const credential = readerCredential(event);
  limitOutputCommentIp("create", readerClientIp(event));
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

async function publicPlayScope(event: H3Event, kind: PlaySessionKind, action: PlayAction) {
  const credential = readerCredential(event);
  limitOutputPlay(action, "ip", readerClientIp(event) ?? "unknown");
  const signedIn =
    kind === "roleplay"
      ? await requireAppUser(event, action === "turn" ? "spend" : undefined)
      : await resolveAppUserFromRequest(event.req);
  const userId = signedIn?.user.userId;
  const { outputs } = signedIn?.app ?? (await getApp());
  const published = await outputs.publication.resolve(credential);
  if (published.target.kind !== kind) return outputNotFound();
  if (published.token) limitOutputPlay(action, "output", published.token.id);
  const token =
    action !== "create" && kind === "web-game"
      ? (event.req.headers.get("x-play-session-token") ?? undefined)
      : undefined;
  if (token && playTokenPattern.test(token))
    limitOutputPlay(action, "player", hashOutputToken(token));
  if (userId) limitOutputPlay(action, "player", userId);
  return { outputs, published, player: { userId, token } };
}

export async function createPublicPlaySession(event: H3Event, kind: PlaySessionKind) {
  const { outputs, published, player } = await publicPlayScope(event, kind, "create");
  const result = await outputs.sessions.create(published, kind, player.userId);
  setResponseStatus(event, 201);
  return result;
}

export async function readPublicPlaySession(event: H3Event, kind: PlaySessionKind) {
  const { outputs, published, player } = await publicPlayScope(event, kind, "read");
  return {
    session: await outputs.sessions.get(published, kind, sharingId(event, "sessionId"), player),
  };
}

export async function savePublicWebGame(event: H3Event) {
  const { outputs, published, player } = await publicPlayScope(event, "web-game", "write");
  assertBodySize(event, PLAY_SESSION_STATE_BYTES * 6 + 4096);
  const { state } = await outputBody(event, playSessionStatePayload);
  return {
    session: await outputs.sessions.saveGame(
      published,
      sharingId(event, "sessionId"),
      player,
      state,
    ),
  };
}

export async function runPublicRoleplayTurn(event: H3Event) {
  const { outputs, published, player } = await publicPlayScope(event, "roleplay", "turn");
  assertBodySize(event, 28 * 1024);
  return outputs.roleplayTurn(
    published,
    sharingId(event, "sessionId"),
    player.userId,
    await outputBody(event, roleplayTurnRequest),
    event.req.signal,
  );
}

function sendVideoBundle(
  event: H3Event,
  { stream, filename }: { stream: Readable; filename: string },
) {
  setHeader(event, "Content-Type", "application/zip");
  setHeader(event, "Content-Disposition", attachmentDisposition(filename));
  setHeader(event, "Cache-Control", "private, no-store");
  return stream;
}

export async function downloadPublicVideoBundle(event: H3Event) {
  const credential = readerCredential(event);
  const { outputs } = await getApp();
  return sendVideoBundle(event, await outputs.bundles.public(credential));
}

export async function downloadAuthorVideoBundle(event: H3Event) {
  const { outputs, scope } = await authorTargetScope(event);
  return sendVideoBundle(event, await outputs.bundles.author(scope));
}
