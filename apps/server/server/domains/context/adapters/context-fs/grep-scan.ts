import type { ObserveCut } from "@meridian/agent-edit/integration";
import { isReservedCommentPath } from "@meridian/contracts/address";
import {
  type DocumentMatch,
  type GrepBlock,
  type GrepLocate,
  type GrepMatcher,
  GrepStopped,
  grepBlocks,
} from "../../grep/matcher.js";
import type { GrepMode } from "../../ports/context-port.js";

const STORED_SLICE = 50;

export interface GrepRead<Shown> {
  observe?: ObserveCut;
  blocks: readonly GrepBlock[];
  revision: string | null;
  locate: GrepLocate;
  shownOf(match: DocumentMatch): Shown | undefined;
}

export interface ScanDocument {
  id: string;
  path: string;
}

export interface ScanHit<Shown> {
  observe?: ObserveCut;
  document: ScanDocument;
  match: DocumentMatch | null;
  matchCount: number;
  revision: string | null;
  shown?: Shown;
}

export interface ScanResult<Shown> {
  hits: ScanHit<Shown>[];
  totalFiles: number;
  exact: boolean;
  stopped: boolean;
}

export type ScanOutcome<Value, Fault> = { ok: true; value: Value } | { ok: false; error: Fault };

export async function scanDocuments<Shown, Fault>(input: {
  documents: readonly ScanDocument[];
  stored(ids: string[]): Promise<ReadonlyMap<string, string>>;
  matcher: GrepMatcher;
  mode: GrepMode;
  headLimit: number;
  signal: AbortSignal;
  read(
    documentIds: readonly string[],
  ): Promise<ReadonlyMap<string, ScanOutcome<GrepRead<Shown>, Fault>>>;
}): Promise<ScanOutcome<ScanResult<Shown>, Fault>> {
  const hits: ScanHit<Shown>[] = [];
  let totalFiles = 0;
  let exact = true;
  let stopped = false;
  const documents = input.documents.filter((document) => !isReservedCommentPath(document.path));
  const sliceSize = Math.max(STORED_SLICE, Math.min(input.headLimit, 200));
  const readOne = async (documentId: string): Promise<ScanOutcome<GrepRead<Shown>, Fault>> => {
    const outcome = (await input.read([documentId])).get(documentId);
    if (!outcome) throw new Error(`Batch grep reader omitted document ${documentId}`);
    return outcome;
  };
  try {
    for (let start = 0; start < documents.length; start += sliceSize) {
      if (input.signal.aborted) throw new GrepStopped();
      const slice = documents.slice(start, start + sliceSize);
      const stored = await input.stored(slice.map(({ id }) => id));
      const sliceItems: Array<
        | { kind: "ready"; hit: ScanHit<Shown> }
        | { kind: "pending"; document: ScanDocument; matchCount: number }
      > = [];
      for (const document of slice) {
        if (input.signal.aborted) throw new GrepStopped();
        const full = hits.length + sliceItems.length >= input.headLimit;
        const loaded: { value?: { read: GrepRead<Shown>; text: string } } = {};
        const load = async (): Promise<ScanOutcome<NonNullable<typeof loaded.value>, Fault>> => {
          if (loaded.value) return { ok: true, value: loaded.value };
          const result = await readOne(document.id);
          if (!result.ok) return result;
          loaded.value = {
            read: result.value,
            text: result.value.blocks.map((block) => block.text).join("\n"),
          };
          return { ok: true, value: loaded.value };
        };
        let text = stored.get(document.id);
        if (text === undefined) {
          if (full) {
            exact = false;
            continue;
          }
          const result = await load();
          if (!result.ok) return result;
          text = result.value.text;
        }
        if (input.matcher.test && !input.matcher.test(text)) continue;
        const matchCount = await input.matcher.count(
          text,
          !full && input.mode !== "files_with_matches",
          input.signal,
        );
        if (matchCount === 0) continue;
        totalFiles += 1;
        if (full) continue;
        if (input.mode !== "content") {
          sliceItems.push({
            kind: "ready",
            hit: {
              document,
              match: null,
              matchCount: input.mode === "count" ? matchCount : 0,
              revision: loaded.value?.read.revision ?? null,
            },
          });
          continue;
        }
        if (loaded.value) {
          const { read } = loaded.value;
          const match = await grepBlocks(read.blocks, input.matcher, read.locate, input.signal);
          const shown = read.shownOf(match);
          sliceItems.push({
            kind: "ready",
            hit: {
              document,
              match,
              matchCount,
              revision: read.revision,
              ...(read.observe ? { observe: read.observe } : {}),
              ...(shown ? { shown } : {}),
            },
          });
        } else {
          sliceItems.push({ kind: "pending", document, matchCount });
        }
      }
      const pendingIds = sliceItems.flatMap((item) =>
        item.kind === "pending" ? [item.document.id] : [],
      );
      let batched: ReadonlyMap<string, ScanOutcome<GrepRead<Shown>, Fault>> | null = null;
      if (pendingIds.length > 0) {
        if (input.signal.aborted) throw new GrepStopped();
        batched = await input.read(pendingIds);
      }
      for (const item of sliceItems) {
        if (item.kind === "ready") {
          hits.push(item.hit);
          continue;
        }
        if (input.signal.aborted) throw new GrepStopped();
        const result = batched?.get(item.document.id);
        if (!result) throw new Error(`Batch grep reader omitted document ${item.document.id}`);
        if (!result.ok) return result;
        const read = result.value;
        const match = await grepBlocks(read.blocks, input.matcher, read.locate, input.signal);
        const shown = read.shownOf(match);
        hits.push({
          document: item.document,
          match,
          matchCount: item.matchCount,
          revision: read.revision,
          ...(read.observe ? { observe: read.observe } : {}),
          ...(shown ? { shown } : {}),
        });
      }
    }
  } catch (cause) {
    if (!(cause instanceof GrepStopped)) throw cause;
    exact = false;
    stopped = true;
  }
  return { ok: true, value: { hits, totalFiles, exact, stopped } };
}
