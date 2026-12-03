import { randomBytes } from "node:crypto";
import type {
  CreateOutputInput,
  CreateOutputTokenInput,
  OutputTargetSummary,
  OutputTokenSummary,
  SpaceSnapshotSummary,
  UpdateOutputInput,
} from "@meridian/contracts/outputs";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { outputTargets, outputTokens, projects, spaceSnapshots } from "@meridian/database/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import { createError } from "nitro/h3";
import {
  currentDrizzleDb,
  runInDrizzleTransaction,
  sqlState,
} from "../../shared/drizzle-transaction.js";
import { requireSpaceRole } from "../projects/index.js";
import { activeOutputTarget, hashOutputToken, outputNotFound } from "./publication.js";
import { publishSnapshot, type SnapshotDependencies } from "./snapshot-builder.js";

type Target = typeof outputTargets.$inferSelect;
type Token = typeof outputTokens.$inferSelect;
export type OutputActor = { spaceId: string; actor: UserId };
export type OutputScope = OutputActor & { outputId: string };

function targetSummary(row: Target): OutputTargetSummary {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

function tokenSummary({ tokenHash: _hash, ...row }: Token): OutputTokenSummary {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

function snapshotSummary(row: typeof spaceSnapshots.$inferSelect): SpaceSnapshotSummary {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

export function createAuthorOutputs(deps: SnapshotDependencies) {
  const tx = () => currentDrizzleDb(deps.db);
  const targets = (spaceId: string, outputId?: string) =>
    tx()
      .select({ target: outputTargets })
      .from(outputTargets)
      .innerJoin(projects, eq(projects.id, outputTargets.spaceId))
      .where(
        and(
          eq(outputTargets.spaceId, spaceId as ProjectId),
          outputId === undefined ? undefined : eq(outputTargets.id, outputId),
          activeOutputTarget(),
        ),
      );

  async function requireTarget(scope: OutputScope, role: "read" | "edit" | "comment") {
    await requireSpaceRole(deps, scope.spaceId, scope.actor, role);
    const [row] = await targets(scope.spaceId, scope.outputId);
    return row?.target ?? outputNotFound();
  }

  function write<T>(spaceId: string, operation: () => Promise<T>) {
    return runInDrizzleTransaction(
      deps.db,
      { label: "outputs.author", writeKeys: { projects: [spaceId] } },
      operation,
    );
  }

  async function save<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch (error) {
      if (sqlState(error) === "23505")
        throw createError({ statusCode: 409, message: "Output slug is already in use" });
      throw error;
    }
  }

  return {
    requireTarget,
    write,
    async list(scope: OutputActor) {
      await requireSpaceRole(deps, scope.spaceId, scope.actor, "read");
      return (
        await targets(scope.spaceId).orderBy(desc(outputTargets.createdAt), desc(outputTargets.id))
      ).map(({ target }) => targetSummary(target));
    },
    create: (scope: OutputActor, input: CreateOutputInput) =>
      save(() =>
        write(scope.spaceId, async () => {
          const project = await requireSpaceRole(deps, scope.spaceId, scope.actor, "edit");
          const [row] = await tx()
            .insert(outputTargets)
            .values({
              ...input,
              spaceId: project.id,
              createdBy: scope.actor,
              includeNodeIds: [...new Set(input.includeNodeIds)],
              config: input.config ?? {},
            })
            .returning();
          return targetSummary(row);
        }),
      ),
    async get(scope: OutputScope) {
      return targetSummary(await requireTarget(scope, "read"));
    },
    update: (scope: OutputScope, input: UpdateOutputInput) =>
      save(() =>
        write(scope.spaceId, async () => {
          const previous = await requireTarget(scope, "edit");
          const now = new Date();
          const [row] = await tx()
            .update(outputTargets)
            .set({
              ...input,
              includeNodeIds: input.includeNodeIds && [...new Set(input.includeNodeIds)],
              config: input.config && { ...previous.config, ...input.config },
              updatedAt: now,
            })
            .where(eq(outputTargets.id, previous.id))
            .returning();
          if (previous.access !== row.access) {
            await tx()
              .update(outputTokens)
              .set({ revokedAt: now })
              .where(and(eq(outputTokens.outputTargetId, row.id), isNull(outputTokens.revokedAt)));
          }
          return targetSummary(row);
        }),
      ),
    revoke: (scope: OutputScope) =>
      write(scope.spaceId, async () => {
        const output = await requireTarget(scope, "edit");
        const now = new Date();
        await tx()
          .update(outputTargets)
          .set({ revokedAt: now, updatedAt: now })
          .where(eq(outputTargets.id, output.id));
      }),
    async publish(scope: OutputScope) {
      const output = await requireTarget(scope, "edit");
      return snapshotSummary(await publishSnapshot(deps, output, scope.actor));
    },
    async snapshots(scope: OutputScope) {
      const output = await requireTarget(scope, "read");
      return (
        await tx()
          .select()
          .from(spaceSnapshots)
          .where(eq(spaceSnapshots.outputTargetId, output.id))
          .orderBy(desc(spaceSnapshots.versionNumber))
      ).map(snapshotSummary);
    },
    async tokens(scope: OutputScope) {
      const output = await requireTarget(scope, "edit");
      return (
        await tx()
          .select()
          .from(outputTokens)
          .where(eq(outputTokens.outputTargetId, output.id))
          .orderBy(desc(outputTokens.createdAt), desc(outputTokens.id))
      ).map(tokenSummary);
    },
    createToken: (scope: OutputScope, input: CreateOutputTokenInput) =>
      write(scope.spaceId, async () => {
        const output = await requireTarget(scope, "edit");
        const expected =
          output.access === "unlisted"
            ? "unlisted"
            : output.access === "invite-only"
              ? "invite"
              : null;
        if (input.kind !== expected || (input.kind === "unlisted" && input.email))
          throw createError({
            statusCode: 422,
            message: "Token kind does not match the output's access",
          });
        const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
        if (expiresAt && expiresAt.getTime() <= Date.now())
          throw createError({ statusCode: 422, message: "Token expiration must be in the future" });
        const token = `out_${randomBytes(32).toString("base64url")}`;
        const [row] = await tx()
          .insert(outputTokens)
          .values({
            ...input,
            expiresAt,
            tokenHash: hashOutputToken(token),
            outputTargetId: output.id,
            createdBy: scope.actor,
          })
          .returning();
        return { token, summary: tokenSummary(row) };
      }),
    revokeToken: (scope: OutputScope, tokenId: string) =>
      write(scope.spaceId, async () => {
        const output = await requireTarget(scope, "edit");
        const where = and(eq(outputTokens.id, tokenId), eq(outputTokens.outputTargetId, output.id));
        const [token] = await tx()
          .select({ revokedAt: outputTokens.revokedAt })
          .from(outputTokens)
          .where(where);
        if (!token) return outputNotFound();
        if (!token.revokedAt)
          await tx().update(outputTokens).set({ revokedAt: new Date() }).where(where);
      }),
  };
}
