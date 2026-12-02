import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  type CreatePlaySessionResponse,
  PLAY_SESSION_STATE_BYTES,
  type PlaySessionKind,
  type PlaySessionState,
  type PlaySessionSummary,
} from "@meridian/contracts/outputs";
import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { playSessions } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { createError } from "nitro/h3";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { hashOutputToken, outputNotFound, type PublishedOutput } from "../publication.js";

type SessionRow = typeof playSessions.$inferSelect;
export type Player = { userId?: UserId; token?: string };

export const playTokenPattern = /^play_[A-Za-z0-9_-]{43}$/;

export function ensureSessionSize(state: PlaySessionState) {
  if (Buffer.byteLength(JSON.stringify(state)) > PLAY_SESSION_STATE_BYTES)
    throw createError({ statusCode: 413, message: "Play session state exceeds 64 KiB" });
}

export function requirePlayer(userId: UserId | undefined): UserId {
  if (!userId) throw createError({ statusCode: 401, message: "Sign in to play" });
  return userId;
}

function summary(row: SessionRow): PlaySessionSummary {
  const { id, kind, outputTargetId, snapshotId, state, createdAt, updatedAt } = row;
  return {
    id,
    kind,
    outputTargetId,
    snapshotId,
    state,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}

function authorize(row: SessionRow, player: Player) {
  if (
    row.playerUserId
      ? player.userId === row.playerUserId
      : row.playerTokenHash &&
        player.token &&
        playTokenPattern.test(player.token) &&
        timingSafeEqual(
          Buffer.from(hashOutputToken(player.token), "hex"),
          Buffer.from(row.playerTokenHash, "hex"),
        )
  )
    return;
  throw createError({
    statusCode: player.userId || player.token ? 403 : 401,
    message: "Play session credentials required",
  });
}

export function createPlaySessions(db: Database) {
  const tx = () => currentDrizzleDb(db);
  async function create(
    published: PublishedOutput,
    kind: PlaySessionKind,
    userId?: UserId,
  ): Promise<CreatePlaySessionResponse> {
    if (kind === "roleplay") requirePlayer(userId);
    if (published.target.kind !== kind) return outputNotFound();
    const playerToken = userId ? undefined : `play_${randomBytes(32).toString("base64url")}`;
    const [row] = await tx()
      .insert(playSessions)
      .values({
        outputTargetId: published.target.id,
        snapshotId: published.snapshot.id,
        kind,
        playerUserId: userId,
        playerTokenHash: playerToken && hashOutputToken(playerToken),
        state:
          kind === "roleplay" ? { turns: [], character: {}, inventory: [], worldDelta: {} } : {},
      })
      .returning();
    return { session: summary(row), ...(playerToken && { playerToken }) };
  }

  async function get(
    published: PublishedOutput,
    kind: PlaySessionKind,
    id: string,
    player: Player,
  ) {
    if (kind === "roleplay") requirePlayer(player.userId);
    if (published.target.kind !== kind) return outputNotFound();
    const [row] = await tx()
      .select()
      .from(playSessions)
      .where(
        and(
          eq(playSessions.id, id),
          eq(playSessions.kind, kind),
          eq(playSessions.outputTargetId, published.target.id),
        ),
      );
    if (!row) return outputNotFound();
    authorize(row, player);
    return summary(row);
  }

  async function save(session: PlaySessionSummary, state: PlaySessionState) {
    ensureSessionSize(state);
    const [row] = await tx()
      .update(playSessions)
      .set({ state, updatedAt: new Date() })
      .where(eq(playSessions.id, session.id))
      .returning();
    return row ? summary(row) : outputNotFound();
  }

  return {
    create,
    get,
    save,
    async saveGame(
      published: PublishedOutput,
      id: string,
      player: Player,
      state: PlaySessionState,
    ) {
      return save(await get(published, "web-game", id, player), state);
    },
  };
}

export type PlaySessions = ReturnType<typeof createPlaySessions>;
