import type { JsonValue } from "@meridian-flow/runtime/gateway/shapes";
import { z } from "zod";

export const playSessionKind = z.enum(["web-game", "roleplay"]);
export type PlaySessionKind = z.infer<typeof playSessionKind>;

export type PlaySessionState = Record<string, JsonValue>;

const postgresText = (text: string) => !text.includes("\0") && !/\p{Surrogate}/u.test(text);
const text = z.string().refine(postgresText);
function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// JSONB rejects NUL and unpaired surrogates; bound depth before walking untrusted JSON.
function validJson(value: unknown, depth = 0): boolean {
  if (depth > 256) return false;
  if (typeof value === "string") return postgresText(value);
  if (typeof value === "number") return Number.isFinite(value);
  if (value === null || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every((item) => validJson(item, depth + 1));
  if (!isRecord(value)) return false;
  return Object.entries(value).every(
    ([key, item]) => postgresText(key) && validJson(item, depth + 1),
  );
}

const json = z.custom<JsonValue>(validJson);
const state = z.custom<PlaySessionState>((value) => isRecord(value) && validJson(value));
export const PLAY_SESSION_STATE_BYTES = 64 * 1024;
export const playSessionStatePayload = z.strictObject({ state });
export type PlaySessionStatePayload = z.infer<typeof playSessionStatePayload>;

export const playSessionSummary = z.strictObject({
  id: z.uuid(),
  outputTargetId: z.uuid(),
  snapshotId: z.uuid(),
  kind: playSessionKind,
  state,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PlaySessionSummary = z.infer<typeof playSessionSummary>;
export type CreatePlaySessionResponse = { session: PlaySessionSummary; playerToken?: string };

const gameFile = z.strictObject({
  itemKey: z.string(),
  path: z.string(),
  url: z.string(),
});
export const webGameManifest = z.strictObject({
  snapshotId: z.uuid(),
  entryItemKey: z.string(),
  codeFiles: z.array(gameFile),
  dataDocuments: z.array(gameFile),
  assets: z.array(gameFile.extend({ mime: z.string().nullable(), size: z.number().nullable() })),
});
export type WebGameManifest = z.infer<typeof webGameManifest>;

export const roleplayTurnRequest = z.strictObject({ message: text.trim().min(1).max(4000) });
export type RoleplayTurnRequest = z.infer<typeof roleplayTurnRequest>;

export const roleplayTurn = z.strictObject({
  role: z.enum(["user", "assistant"]),
  content: text,
});
export const roleplayStateDelta = z.strictObject({
  character: state.optional(),
  inventory: z.array(json).optional(),
  worldDelta: state.optional(),
});
export const roleplayState = roleplayStateDelta.required().extend({ turns: z.array(roleplayTurn) });
export const roleplayTurnResponse = z.strictObject({
  turns: z.array(roleplayTurn),
  stateDelta: roleplayStateDelta,
});
export type RoleplayTurnResponse = z.infer<typeof roleplayTurnResponse>;

const bundleItem = z.strictObject({
  itemKey: z.string(),
  path: z.string(),
  title: z.string(),
});
export const videoBundleManifest = z.strictObject({
  formatVersion: z.literal(1),
  output: z.strictObject({ id: z.uuid(), title: z.string(), description: z.string().nullable() }),
  snapshot: z.strictObject({
    id: z.uuid(),
    versionNumber: z.number().int(),
    createdAt: z.iso.datetime(),
  }),
  episodes: z.array(bundleItem),
  scripts: z.array(bundleItem),
  storyboards: z.array(bundleItem),
  assets: z.array(bundleItem.extend({ mime: z.string().nullable(), size: z.number().nullable() })),
  documents: z.array(bundleItem),
  mountedWorlds: z.array(
    z.strictObject({
      spaceId: z.uuid(),
      alias: z.string(),
      path: z.string(),
      title: z.string(),
      treeVersion: z.string(),
    }),
  ),
});
export type VideoBundleManifest = z.infer<typeof videoBundleManifest>;
