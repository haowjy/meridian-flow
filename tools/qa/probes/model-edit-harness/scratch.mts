import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { type DraftId, newDraftId } from "@meridian/contracts";
import type { DocumentId, WorkId } from "@meridian/contracts/runtime";
import { createDb, type Database } from "@meridian/database";
import { runMigrations } from "@meridian/database/migration-runner";
import {
  encodeEnvelope,
  freshPeerId,
  RoomDocs,
  readDocument,
  writeDocument,
} from "@meridian/document-model";
import { blocksOf, nodeOf, shapeSchemaOf } from "@meridian/loro-prosemirror";
import {
  buildDocumentSchema,
  COLLAB_SCHEMA_VERSION,
  packCollabSchemaVersion,
} from "@meridian/prosemirror-schema";
import postgres from "postgres";
import { createPostgresDocumentRooms } from "../../../../apps/server/server/domains/collab/rooms/postgres-document-rooms.ts";
import { createNoopEventSink } from "../../../../apps/server/server/domains/observability/index.ts";
import { ensurePersonalSpace } from "../../../../apps/server/server/domains/projects/index.ts";
import {
  currentDrizzleDb,
  runInDrizzleTransaction,
} from "../../../../apps/server/server/shared/drizzle-transaction.ts";
import { treeSeeder } from "../../../../apps/server/server/test-support/tree-seed.ts";
import type { View } from "../../../../packages/project-tree/src/index.ts";
import {
  dropDatabaseForUrl,
  ensureDatabaseForUrl,
  isCiRunnerPostgres,
  LOCAL_DEV_POSTGRES_PORT,
} from "../../../dev/lib/dev-db.ts";
import { resolveCurrentRepoRoot } from "../../../dev/lib/dev-env.ts";

const SCRATCH_PREFIX = "lfd_probe_";

export type Harness = Awaited<ReturnType<typeof openHarness>>;

export async function createScratchDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const { DATABASE_URL } = process.env;
  const server = new URL(
    DATABASE_URL && isCiRunnerPostgres(DATABASE_URL)
      ? DATABASE_URL
      : `postgresql://postgres:postgres@127.0.0.1:${LOCAL_DEV_POSTGRES_PORT}/postgres`,
  );
  server.pathname = `/${SCRATCH_PREFIX}${process.pid}_${Date.now().toString(36)}`;
  const url = server.href;
  const drop = () => dropDatabaseForUrl(url, []).then(() => undefined);
  await ensureDatabaseForUrl(url);
  try {
    await runMigrations({
      databaseUrl: url,
      migrationsDirectory: resolve(resolveCurrentRepoRoot(), "packages/database/src/migrations"),
    });
  } catch (error) {
    await drop();
    throw error;
  }
  return { url, drop };
}

export async function openHarness(url: string) {
  const name = new URL(url).pathname.slice(1);
  if (!name.startsWith(SCRATCH_PREFIX))
    throw new Error(`Probes write only to a ${SCRATCH_PREFIX}* scratch database, not ${name}`);
  const db: Database = createDb(url, {
    max: 6,
    postgres: { connection: { application_name: "lfd-probe", statement_timeout: 15_000 } },
  });
  const raw = postgres(url, { max: 3, connection: { statement_timeout: 15_000 } });
  const ids = {
    user: randomUUID(),
    project: randomUUID(),
    source: randomUUID(),
  };
  await raw`insert into users(id,external_id,email) values (${ids.user},${`probe-${ids.user}`},${`probe-${ids.user}@example.invalid`})`;
  await ensurePersonalSpace(db, ids.user);
  await raw`insert into projects(id,user_id,name,tree_list_id) values (${ids.project},${ids.user},'probe',${ids.source})`;

  const seeds = treeSeeder(db);
  const schema = buildDocumentSchema();
  const shape = shapeSchemaOf(schema);
  const rooms = createPostgresDocumentRooms({
    db,
    schema,
    eventSink: createNoopEventSink(),
    schemaVersion: packCollabSchemaVersion(COLLAB_SCHEMA_VERSION),
  });
  const live = (documentId: string) => ({ kind: "live", documentId }) as const;
  const storedLive = <T,>(documentId: string, use: (docs: RoomDocs) => T | Promise<T>) =>
    runInDrizzleTransaction(db, async () => {
      const docs = await rooms.read(live(documentId), { peer: freshPeerId() });
      try {
        return await use(docs);
      } finally {
        docs.free();
      }
    });

  let documents = 0;
  return {
    url,
    db,
    raw,
    ids,

    async seedWork(label: string) {
      const workId = randomUUID() as WorkId;
      const draftId: DraftId = newDraftId();
      const threadId = randomUUID();
      const turnId = randomUUID();
      const [counter] = await raw<{ n: number }[]>`
        insert into project_handle_counters(project_id,kind,n) values (${ids.project},'work',1)
        on conflict (project_id,kind) do update set n=project_handle_counters.n+1 returning n`;
      const handle = `w${counter.n}`;
      await raw.begin(async (tx) => {
        await tx`insert into drafts(id,project_id,work_id,is_default,created_by) values (${draftId},${ids.project},${workId},true,${ids.user})`;
        await tx`insert into works(id,project_id,created_by_user_id,name,handle) values (${workId},${ids.project},${ids.user},${label},${handle})`;
      });
      await raw`insert into threads(id,root_thread_id,project_id,created_by_user_id,title,kind,ai_write_mode,draft_id) values (${threadId},${threadId},${ids.project},${ids.user},${label},'primary','draft',${draftId})`;
      await raw`insert into turns(id,thread_id,position,role,origin,status) values (${turnId},${threadId},1,'assistant','assistant','complete')`;
      await raw`insert into thread_works(thread_id,work_id,project_id,is_primary) values (${threadId},${workId},${ids.project},true)`;
      return { workId, draftId, threadId, turnId, handle };
    },

    async seedDocument(label: string, text = "Base", seed: { view?: View; actor?: string } = {}) {
      documents += 1;
      const documentId = randomUUID() as DocumentId;
      await seeds.document(ids.source, `manuscript/${label}-${documents}.md`, {
        id: documentId,
        ...seed,
      });
      const docs = RoomDocs.create(shape, freshPeerId());
      try {
        const paragraph = schema.nodes.paragraph.create({ id: "p" }, schema.text(text));
        writeDocument(docs, blocksOf(schema.topNodeType.create(null, [paragraph])));
        await runInDrizzleTransaction(
          db,
          { label: "probe.seed_document", writeKeys: { projects: [ids.project] } },
          () =>
            rooms.seed(currentDrizzleDb(db), live(documentId), encodeEnvelope(docs.snapshots())),
        );
      } finally {
        docs.free();
      }
      return { documentId };
    },

    liveParagraphs: (documentId: string): Promise<string[]> =>
      storedLive(documentId, (docs) =>
        readDocument(docs).map((block) => nodeOf(schema, block).textContent),
      ),

    writerBatch(documentId: string, index: number, suffix: string) {
      return storedLive(documentId, (docs) => {
        const since = docs.shownVersion();
        const blocks = readDocument(docs).map((block) => nodeOf(schema, block));
        const target = blocks[index];
        if (!target) throw new Error(`the document has no block ${index}`);
        blocks[index] = target.type.create(target.attrs, schema.text(target.textContent + suffix));
        writeDocument(docs, blocksOf(schema.topNodeType.create(null, blocks)));
        return encodeEnvelope(docs.exportSince(since));
      });
    },

    async close() {
      await rooms.close();
      await db.close();
      await raw.end();
    },
  };
}

export function gate(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>((done) => {
    open = done;
  });
  return { wait, open };
}
