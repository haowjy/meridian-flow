import type { AgentEditCodec } from "../codec-adapter.js";
import type { Block } from "../codec-types.js";
import type { DocumentProjection } from "../model/types.js";
export interface EchoHunk {
  mode: "truncated" | "full";
  blocks: BlockSnapshot[];
}

export interface BlockSnapshot {
  key: string;
  body: string;
  node: Block;
}

export interface EchoInput {
  before: readonly BlockSnapshot[];
  after: readonly BlockSnapshot[];
  agentTouchedBlocks: readonly string[];
  agentDeletedBlocks: readonly string[];
}

export interface DocumentSnapshot {
  projection: DocumentProjection;
  blocks: BlockSnapshot[];
}

export function snapshotProjected(
  projection: DocumentProjection,
  codec: AgentEditCodec,
): DocumentSnapshot {
  const bodies = codec.serializeBlockBodies(projection.map((block) => block.node));
  const blocks = projection.map(({ key, node }, index) => ({
    key,
    node,
    body: bodies[index].body,
  }));
  return { projection, blocks };
}

export function computeEcho(input: EchoInput): EchoHunk[] {
  const echoIndexes = uniqueEchoIndexes(input);
  if (echoIndexes.length === 0) return [];

  const beforeById = new Map(input.before.map((block) => [blockIdentity(block), block]));
  const hunks = echoIndexes.flatMap((index): EchoHunk[] => {
    const block = input.after[index];
    if (!block) return [];
    const previous = beforeById.get(blockIdentity(block));
    const mode = !previous || previous.body !== block.body ? "full" : "truncated";
    return [
      {
        mode,
        blocks: [block],
      },
    ];
  });
  return mergeEchoHunks(hunks);
}

function windowOf(targets: Iterable<number>, blockCount: number): number[] {
  const indexes = new Set<number>();
  for (const target of targets) {
    for (
      let index = Math.max(0, target - 1);
      index <= Math.min(blockCount - 1, target + 1);
      index += 1
    )
      indexes.add(index);
  }
  return [...indexes].sort((left, right) => left - right);
}

function uniqueEchoIndexes(input: EchoInput): number[] {
  const afterIndex = new Map(input.after.map((block, index) => [blockIdentity(block), index]));
  const beforeIndex = new Map(input.before.map((block, index) => [blockIdentity(block), index]));
  const candidateIndexes = new Set<number>();

  for (const block of input.agentTouchedBlocks) {
    const index = afterIndex.get(blockIdentity(block));
    if (index !== undefined) candidateIndexes.add(index);
  }
  const indexes = new Set(windowOf(candidateIndexes, input.after.length));
  for (const block of input.agentDeletedBlocks) {
    const deletedIndex = beforeIndex.get(blockIdentity(block));
    if (deletedIndex === undefined) continue;
    for (const index of adjacentSurvivorIndexes(input.before, afterIndex, deletedIndex)) {
      indexes.add(index);
    }
  }
  return [...indexes].sort((a, b) => a - b);
}

function adjacentSurvivorIndexes(
  before: readonly BlockSnapshot[],
  afterIndex: ReadonlyMap<string, number>,
  deletedIndex: number,
): number[] {
  const indexes: number[] = [];
  for (let index = deletedIndex - 1; index >= 0; index -= 1) {
    const survivor = afterIndex.get(blockIdentity(before[index]));
    if (survivor !== undefined) {
      indexes.push(survivor);
      break;
    }
  }
  for (let index = deletedIndex + 1; index < before.length; index += 1) {
    const survivor = afterIndex.get(blockIdentity(before[index]));
    if (survivor !== undefined) {
      indexes.push(survivor);
      break;
    }
  }
  return indexes;
}

function mergeEchoHunks(hunks: EchoHunk[]): EchoHunk[] {
  const merged: EchoHunk[] = [];
  for (const hunk of hunks) {
    const last = merged.at(-1);
    if (!last || last.mode !== hunk.mode) {
      merged.push({ mode: hunk.mode, blocks: [...hunk.blocks] });
      continue;
    }
    last.blocks.push(...hunk.blocks);
  }
  return merged;
}

function blockIdentity(block: { key: string } | string): string {
  return typeof block === "string" ? block : block.key;
}
