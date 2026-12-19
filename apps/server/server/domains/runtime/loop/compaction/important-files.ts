import {
  type DocumentView,
  type ReadToolInput,
  ReadToolInputParser,
  readToolInputSchema,
  splitDocumentFile,
} from "@meridian/agent-edit/integration";
import { documentPathKey } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { DocumentRevisionEvidence, ReferenceOccurrence } from "@meridian/contracts/protocol";
import type { JsonObject } from "@meridian/contracts/threads";
import {
  estimateModelPartTokens,
  type GenerateRequest,
  type TokenizerFamily,
} from "@meridian-flow/runtime/gateway";
import { canonicalizeJsonObject } from "../../../../shared/canonical-json.js";
import { modelToolSchema } from "../../tools/model-tool-schema.js";
import type { RecordedDocuments } from "./elide.js";

const KEEP_OPEN_HEADING = "## Documents to keep open";
const RECENT_DOCUMENTS_COUNT = 3;

export function keepOpenInstructions(view: DocumentView) {
  const schema = modelToolSchema(readToolInputSchema(view.descriptions));
  const schemaText = JSON.stringify(schema);
  const canonicalSchema = JSON.stringify(canonicalizeJsonObject(schema));
  return (tools: GenerateRequest["tools"]) => {
    const advertisedSchema = tools?.find((tool) => tool.name === "read")?.inputSchema;
    return [
      KEEP_OPEN_HEADING,
      "End the summary with this section: one JSON object of ordinary read arguments per line, most important first. No tool calls or code fences.",
      "Name only documents this conversation showed. Leave the section empty if none apply.",
      ...(advertisedSchema &&
      JSON.stringify(canonicalizeJsonObject(advertisedSchema)) === canonicalSchema
        ? ["Use the read tool's arguments exactly."]
        : ["Use this read input schema:", schemaText]),
      "Failed or oversized reads are omitted, never retried with different arguments. The server replaces this list with the reads it actually re-shows.",
      "",
      "Example:",
      '{"path":".meridian/scratch/plan"}',
      '{"path":"Chapter 1#the-duel"}',
      ...view.descriptions.pagingExamples,
    ];
  };
}

export function parseImportantFiles(text: string): { summary: string; listedLines: string[] } {
  const summary: string[] = [];
  const listedLines: string[] = [];
  let section: "keep" | "omit" | null = null;
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    const heading = trimmed
      .match(/^#{1,6}\s+(.+?)\s*$/u)?.[1]
      ?.replace(/[\s:#]+$/u, "")
      .trim()
      .toLowerCase();
    if (heading === "documents to keep open" || heading === "documents not re-shown") {
      section = heading === "documents to keep open" ? "keep" : "omit";
      continue;
    }
    if (/^#{1,6}\s/u.test(trimmed)) section = null;
    if (section === null) summary.push(line);
    if (section !== "keep") continue;
    const item = trimmed.replace(/^(?:[-*+]|\d+[.)])\s+/u, "").trim();
    if (item) listedLines.push(item);
  }
  return { summary: summary.join("\n").trim(), listedLines };
}

interface ImportantFileCandidate {
  documentId: string;
  uri: string;
  input: ReadToolInput;
}

// Sort object keys before labeling; jsonb can reorder them and change pricing or replay bytes
export function readInputLabel(input: JsonObject): string {
  return JSON.stringify(canonicalizeJsonObject(input));
}

export function importantFileText(input: JsonObject, text: string): string {
  return `Read result for ${readInputLabel(input)}, re-shown after the summary:\n${text}`;
}

const TRIGGER_MARGIN_TOKENS = 1_000;

export function reshowBudgetTokens(input: {
  triggerTokens: number | null;
  baseTokens: number;
}): number {
  if (input.triggerTokens === null) return Number.POSITIVE_INFINITY;
  return Math.max(
    0,
    Math.floor((input.triggerTokens - input.baseTokens) / 2) - TRIGGER_MARGIN_TOKENS,
  );
}

export function importantFileCandidates(
  recorded: RecordedDocuments,
  listedLines: readonly string[],
): { candidates: ImportantFileCandidate[]; unknownUriCount: number } {
  const newestFirst = [...recorded.values()]
    .reverse()
    .flatMap((refs) => [...(refs ?? [])].reverse());
  const byUri = new Map<string, DocumentRevisionEvidence>();
  const recent: ImportantFileCandidate[] = [];
  const recentIds = new Set<string>();
  for (const ref of newestFirst) {
    if (!ref.uri) continue;
    if (!byUri.has(ref.uri)) byUri.set(ref.uri, ref);
    if (recentIds.has(ref.documentId)) continue;
    recentIds.add(ref.documentId);
    if (recent.length < RECENT_DOCUMENTS_COUNT)
      recent.push({ documentId: ref.documentId, uri: ref.uri, input: { path: ref.uri } });
  }
  const seen = new Set<string>();
  const candidates: ImportantFileCandidate[] = [];
  let unknownUriCount = 0;
  for (const line of listedLines) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      unknownUriCount++;
      continue;
    }
    const path = value && typeof value === "object" && "path" in value ? value.path : undefined;
    if (typeof path !== "string") {
      unknownUriCount++;
      continue;
    }
    const { filePath, fragment } = splitDocumentFile(path);
    const parsedUri = parseToolAddress(documentPathKey(filePath));
    const ref = parsedUri ? byUri.get(parsedUri.normalized) : undefined;
    if (!ref?.uri) {
      unknownUriCount++;
      continue;
    }
    const duplicate = seen.has(ref.documentId);
    seen.add(ref.documentId);
    const parsed = ReadToolInputParser.safeParse(value);
    if (!parsed.success) {
      unknownUriCount++;
      continue;
    }
    if (!duplicate)
      candidates.push({
        documentId: ref.documentId,
        uri: ref.uri,
        input: { ...parsed.data, path: ref.uri + (fragment === undefined ? "" : `#${fragment}`) },
      });
  }
  for (const candidate of recent) {
    if (seen.has(candidate.documentId)) continue;
    seen.add(candidate.documentId);
    candidates.push(candidate);
  }
  return { candidates, unknownUriCount };
}

export function documentsSection(labels: readonly string[]): string {
  if (!labels.length) return "";
  return [KEEP_OPEN_HEADING, ...labels.map((label) => `- ${label}`)].join("\n");
}

export async function chooseImportantFiles<
  T extends { text: string; instructionsText?: string },
>(input: {
  candidates: readonly ImportantFileCandidate[];
  budgetTokens: number;
  tokenizer: TokenizerFamily;
  read: (
    reference: Extract<ReferenceOccurrence, { kind: "document" }>,
    input: ReadToolInput,
  ) => Promise<T | null>;
  onKeep?: (item: {
    reference: Extract<ReferenceOccurrence, { kind: "document" }>;
    input: ReadToolInput;
    read: T;
  }) => void;
}): Promise<
  {
    reference: Extract<ReferenceOccurrence, { kind: "document" }>;
    input: ReadToolInput;
    read: T;
  }[]
> {
  const listTokens = estimateModelPartTokens(
    {
      type: "text",
      text: `\n\n${documentsSection(input.candidates.map((candidate) => readInputLabel(candidate.input)))}`,
    },
    input.tokenizer,
  );
  let remaining = Math.max(0, input.budgetTokens - listTokens);
  const kept: {
    reference: Extract<ReferenceOccurrence, { kind: "document" }>;
    input: ReadToolInput;
    read: T;
  }[] = [];
  for (const candidate of input.candidates) {
    if (remaining <= 0) break;
    const uri = candidate.uri;
    const reference: Extract<ReferenceOccurrence, { kind: "document" }> = {
      type: "reference",
      kind: "document",
      documentId: candidate.documentId,
      uri,
      text: uri,
    };
    const read = await input.read(reference, candidate.input);
    if (!read) continue;
    const rendered = [importantFileText(candidate.input, read.text), read.instructionsText]
      .filter(Boolean)
      .join("\n\n");
    const tokens = estimateModelPartTokens({ type: "text", text: rendered }, input.tokenizer);
    if (tokens > remaining) continue;
    remaining -= tokens;
    const item = { reference, input: candidate.input, read };
    input.onKeep?.(item);
    kept.push(item);
  }
  return kept;
}
