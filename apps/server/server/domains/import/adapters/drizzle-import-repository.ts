import { IMPORT_NEEDS_LOOK_REASONS, type ImportCounts } from "@meridian/contracts";
import type { ImageDimensions } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { importEntries, imports, projects } from "@meridian/database/schema";
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { chunks } from "../../../shared/chunks.js";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import type { FileReceipt } from "../domain/receipt.js";
import type {
  EntryAhead,
  ImportEntry,
  ImportEntrySelection,
  ImportRecord,
  ImportRepository,
} from "../ports/import-repository.js";

type EntryRow = typeof importEntries.$inferSelect;
type StoredSpec = ImportEntrySelection &
  Partial<Omit<FileReceipt["facts"], "kind">> & {
    fileKind?: FileReceipt["facts"]["kind"];
    aliases?: string[];
    hasPreview?: boolean;
    imageDimensions?: ImageDimensions | null;
    previewDimensions?: ImageDimensions | null;
  };
function projectEntry(row: EntryRow): ImportEntry {
  const {
    fileKind,
    filetype,
    mimeType,
    name,
    extension,
    aliases,
    hasPreview,
    imageDimensions,
    previewDimensions,
    ...selection
  } = row.spec as StoredSpec;
  let receipt: FileReceipt | null = null;
  if (row.kind === "file" && row.objectKey !== null) {
    if (
      row.storageUrl === null ||
      row.receivedSize === null ||
      row.sha256 === null ||
      fileKind === undefined ||
      filetype === undefined ||
      mimeType === undefined ||
      name === undefined ||
      extension === undefined ||
      aliases === undefined
    )
      throw new Error(`Incomplete import receipt: ${row.id}`);
    receipt = {
      objectKey: row.objectKey,
      storageUrl: row.storageUrl,
      receivedSize: row.receivedSize,
      sha256: row.sha256,
      hasPreview: hasPreview ?? false,
      ...(imageDimensions ? { imageDimensions } : {}),
      ...(previewDimensions ? { previewDimensions } : {}),
      facts: { kind: fileKind, filetype, mimeType, name, extension },
      aliases,
    };
  }
  return {
    id: row.id,
    importId: row.importId,
    ordinal: row.ordinal,
    kind: row.kind,
    entryId: row.entryId,
    selection,
    receipt,
    state: row.state,
    reason: row.reason,
    changedAfterUpload: row.changedAfterUpload,
    convertedKey: row.convertedKey,
  } as ImportEntry;
}
function receiptColumns(receipt: FileReceipt | null) {
  const { kind: fileKind, ...facts } = receipt?.facts ?? {};
  return {
    objectKey: receipt?.objectKey ?? null,
    storageUrl: receipt?.storageUrl ?? null,
    receivedSize: receipt?.receivedSize ?? null,
    sha256: receipt?.sha256 ?? null,
    facts: receipt
      ? {
          ...facts,
          fileKind,
          aliases: receipt.aliases,
          hasPreview: receipt.hasPreview,
          ...(receipt.imageDimensions ? { imageDimensions: receipt.imageDimensions } : {}),
          ...(receipt.previewDimensions ? { previewDimensions: receipt.previewDimensions } : {}),
        }
      : {},
  };
}
export function createDrizzleImportRepository(db: Database): ImportRepository {
  const tx = () => currentDrizzleDb(db);
  const read = async (id: string, lock = false) => {
    const query = tx().select().from(imports).where(eq(imports.id, id));
    const [row] = await (lock ? query.for("update") : query);
    return row ? (row as ImportRecord) : null;
  };
  const open = (userId: string) =>
    and(eq(imports.userId, userId), isNull(imports.acknowledgedAt), isNull(projects.deletedAt));
  const insertEntries = async (entries: ImportEntry[]) => {
    for (const batch of chunks(entries, 1000))
      await tx()
        .insert(importEntries)
        .values(
          batch.map(({ selection, receipt, ...entry }) => {
            const { facts, ...columns } = receiptColumns(receipt);
            return { ...entry, ...columns, spec: { ...selection, ...facts } };
          }),
        );
  };
  return {
    async organizeTransaction(fence, run) {
      return runInDrizzleTransaction(
        db,
        {
          label: "import.organize",
          writeKeys: { projects: [fence.projectId] },
          retryMissingWriteKeys: true,
        },
        async () => {
          const database = currentDrizzleDb(db);
          const [record] = await database
            .select()
            .from(imports)
            .where(eq(imports.id, fence.importId))
            .for("update");
          if (
            (record?.state !== "organizing" && record?.state !== "finishing") ||
            record.leaseToken !== fence.token ||
            record.leaseUntil === null
          )
            return { kind: "stale_owner" as const };
          const [lease] = await database
            .select({ current: sql<boolean>`${imports.leaseUntil} > clock_timestamp()` })
            .from(imports)
            .where(eq(imports.id, fence.importId));
          if (!lease?.current) return { kind: "stale_owner" as const };
          if (!record.projectId) return { kind: "project_unavailable" as const };
          const [project] = await database
            .select({ id: projects.id })
            .from(projects)
            .where(and(eq(projects.id, record.projectId), isNull(projects.deletedAt)));
          if (!project) return { kind: "project_unavailable" as const };
          return { kind: "committed" as const, value: await run(record as ImportRecord) };
        },
      );
    },
    transaction: (run, { projectId, label, userId } = { label: "import.read" }) =>
      runInDrizzleTransaction(
        db,
        {
          label,
          writeKeys: { projects: projectId ? [projectId] : [], accounts: userId ? [userId] : [] },
        },
        run,
      ),
    async now() {
      const rows = await tx().execute(sql`SELECT clock_timestamp() AS now`);
      return new Date(rows[0].now as string);
    },
    read,
    lock: (id) => read(id, true),
    async insert(record, entries) {
      const [inserted] = await tx()
        .insert(imports)
        .values(record)
        .onConflictDoNothing({ target: imports.id })
        .returning({ id: imports.id });
      if (!inserted) return false;
      await insertEntries(entries);
      return true;
    },
    async addDerivedEntries(importId, replaceDerived, entries) {
      if (replaceDerived.length)
        await tx()
          .delete(importEntries)
          .where(
            and(
              eq(importEntries.importId, importId),
              inArray(sql`${importEntries.spec}->>'derivedFrom'`, replaceDerived),
            ),
          );
      await insertEntries(entries);
    },
    async update(id, patch) {
      await tx().update(imports).set(patch).where(eq(imports.id, id));
    },
    async entries(id) {
      return (
        await tx()
          .select()
          .from(importEntries)
          .where(eq(importEntries.importId, id))
          .orderBy(importEntries.ordinal)
      ).map(projectEntry);
    },
    async fileEntries(importId, entryIds) {
      return (
        await tx()
          .select()
          .from(importEntries)
          .where(
            and(
              eq(importEntries.importId, importId),
              eq(importEntries.kind, "file"),
              inArray(importEntries.entryId, entryIds),
            ),
          )
      ).map((row) => projectEntry(row) as Extract<ImportEntry, { kind: "file" }>);
    },
    async updateEntries(importId, patches) {
      const columns = [
        ["facts", "spec", "jsonb"],
        ["state", "state", "text"],
        ["reason", "reason", "text"],
        ["changedAfterUpload", "changed_after_upload", "boolean"],
        ["storageUrl", "storage_url", "text"],
        ["objectKey", "object_key", "text"],
        ["convertedKey", "converted_key", "text"],
        ["receivedSize", "received_size", "bigint"],
        ["sha256", "sha256", "text"],
      ] as const satisfies readonly (readonly [
        (
          | keyof ReturnType<typeof receiptColumns>
          | "state"
          | "reason"
          | "changedAfterUpload"
          | "convertedKey"
        ),
        string,
        string,
      ])[];
      const names = columns.flatMap(([, name]) => [
        sql.identifier(`has_${name}`),
        sql.identifier(name),
      ]);
      for (const batch of chunks(patches, 500)) {
        const rows = batch
          .map(({ id, patch: { receipt, ...patch } }) => ({
            id,
            patch: { ...patch, ...(receipt === undefined ? {} : receiptColumns(receipt)) },
          }))
          .map(
            ({ id, patch }) =>
              sql`(${sql.join(
                [
                  sql`${id}::uuid`,
                  ...columns.flatMap(([key, , type]) => [
                    sql`${patch[key] !== undefined}::boolean`,
                    sql`${key === "facts" && patch.facts !== undefined ? JSON.stringify(patch.facts) : (patch[key] ?? null)}::${sql.raw(type)}`,
                  ]),
                ],
                sql`, `,
              )})`,
          );
        const assignments = columns.map(([, name]) => {
          const column = sql.identifier(name);
          return sql`${column} = CASE WHEN v.${sql.identifier(`has_${name}`)} THEN ${name === "spec" ? sql`e.${column} || v.${column}` : sql`v.${column}`} ELSE e.${column} END`;
        });
        await tx().execute(sql`
          UPDATE import_entries AS e SET ${sql.join(assignments, sql`, `)}
          FROM (VALUES ${sql.join(rows, sql`, `)}) AS v(id, ${sql.join(names, sql`, `)})
          WHERE e.import_id = ${importId}::uuid AND e.id = v.id
        `);
      }
    },
    async transitionEntries(importId, from, patch, ids) {
      await tx()
        .update(importEntries)
        .set(patch)
        .where(
          and(
            eq(importEntries.importId, importId),
            inArray(importEntries.state, from),
            ids === undefined ? undefined : inArray(importEntries.id, ids),
          ),
        );
    },
    async writeAhead(importId, rows) {
      for (const batch of chunks(rows, 500)) {
        const values = batch.map(
          ({ id, ahead }) => sql`(${id}::uuid, ${JSON.stringify(ahead)}::jsonb)`,
        );
        await tx().execute(sql`
          UPDATE import_entries AS e SET ahead = v.ahead
          FROM (VALUES ${sql.join(values, sql`, `)}) AS v(id, ahead)
          WHERE e.import_id = ${importId}::uuid AND e.id = v.id`);
      }
    },
    async readAhead(importId) {
      const rows = await tx()
        .select({ id: importEntries.id, ahead: importEntries.ahead })
        .from(importEntries)
        .where(and(eq(importEntries.importId, importId), isNotNull(importEntries.ahead)));
      return new Map(rows.map((row) => [row.id, row.ahead as EntryAhead]));
    },
    async refreshCounts(id) {
      const [counts] = await tx()
        .select({
          files: sql<number>`count(*)::int`,
          bytes: sql<number>`coalesce(sum(coalesce(${importEntries.receivedSize}, CASE WHEN ${importEntries.state} IN ('failed','skipped') THEN 0 ELSE (${importEntries.spec}->>'size')::bigint END)), 0)::float8`,
          received: sql<number>`count(*) FILTER (WHERE ${importEntries.objectKey} IS NOT NULL)::int`,
          receivedBytes: sql<number>`coalesce(sum(${importEntries.receivedSize}),0)::float8`,
          prepared: sql<number>`count(*) FILTER (WHERE ${importEntries.state} = 'prepared')::int`,
          organized: sql<number>`count(*) FILTER (WHERE ${importEntries.state} = 'organized')::int`,
          skipped: sql<number>`count(*) FILTER (WHERE ${importEntries.state} = 'skipped')::int`,
          failed: sql<number>`count(*) FILTER (WHERE ${importEntries.state} = 'failed')::int`,
          needsLook: sql<number>`count(*) FILTER (WHERE ${inArray(importEntries.reason, IMPORT_NEEDS_LOOK_REASONS)} OR ${importEntries.changedAfterUpload})::int`,
        })
        .from(importEntries)
        .where(
          and(
            eq(importEntries.importId, id),
            ne(importEntries.kind, "folder"),
            sql`${importEntries.spec}->>'derivedFrom' IS NULL`,
          ),
        );
      await tx().update(imports).set({ counts }).where(eq(imports.id, id));
      return counts as ImportCounts;
    },
    async hasAwaiting(id) {
      const [row] = await tx()
        .select({ id: importEntries.id })
        .from(importEntries)
        .where(and(eq(importEntries.importId, id), eq(importEntries.state, "awaiting")))
        .limit(1);
      return Boolean(row);
    },
    async listOpen(userId) {
      return (
        await tx()
          .select({ record: imports })
          .from(imports)
          .innerJoin(projects, eq(projects.id, imports.projectId))
          .where(open(userId))
          .orderBy(desc(imports.createdAt))
      ).map(({ record }) => record as ImportRecord);
    },
    async countOpen(userId) {
      const [row] = await tx()
        .select({ count: sql<number>`count(*)::int` })
        .from(imports)
        .innerJoin(projects, eq(projects.id, imports.projectId))
        .where(
          and(
            open(userId),
            inArray(imports.state, ["uploading", "organizing", "finishing", "failed"]),
          ),
        );
      return row.count;
    },
    async waiting(record) {
      if ((record.state !== "organizing" && record.state !== "finishing") || !record.projectId)
        return false;
      const [row] = await tx()
        .select({ id: imports.id })
        .from(imports)
        .where(
          and(
            eq(imports.projectId, record.projectId),
            ne(imports.id, record.id),
            inArray(imports.state, ["organizing", "finishing"]),
            isNotNull(imports.leaseToken),
            sql`${imports.leaseUntil} > now()`,
          ),
        )
        .limit(1);
      return Boolean(row);
    },
    async maintenanceCandidates(limit, cutoffs) {
      return (await tx()
        .select()
        .from(imports)
        .where(sql`
        (${imports.projectId} IS NULL AND (${imports.state} <> 'cancelled' OR EXISTS (SELECT 1 FROM import_entries e WHERE e.import_id = ${imports.id})))
        OR (${imports.state} IN ('uploading','failed') AND ${imports.lastActivityAt} < ${cutoffs.expiryBefore.toISOString()}::timestamptz)
        OR (${imports.state} IN ('uploading','organizing','finishing','failed') AND ${imports.lastActivityAt} > ${cutoffs.activeSince.toISOString()}::timestamptz AND (${imports.objectsSweptAt} IS NULL OR ${imports.objectsSweptAt} < ${cutoffs.resweepBefore.toISOString()}::timestamptz))
        OR (${imports.state} IN ('finished','cancelled') AND (${imports.objectsSweptAt} IS NULL OR (${imports.finalSweepAt} IS NULL AND ${imports.finishedAt} <= ${cutoffs.finalSweepBefore.toISOString()}::timestamptz) OR (${imports.objectsSweptAt} < ${imports.finishedAt} + ${cutoffs.resweepDelayMs} * interval '1 millisecond' AND ${imports.finishedAt} < ${cutoffs.resweepBefore.toISOString()}::timestamptz)))
        OR (${imports.acknowledgedAt} < ${cutoffs.retentionBefore.toISOString()}::timestamptz AND EXISTS (SELECT 1 FROM import_entries e WHERE e.import_id = ${imports.id}))
      `)
        .orderBy(imports.lastActivityAt)
        .limit(limit)) as ImportRecord[];
    },
    async deleteEntries(id) {
      await tx().delete(importEntries).where(eq(importEntries.importId, id));
    },
  };
}
