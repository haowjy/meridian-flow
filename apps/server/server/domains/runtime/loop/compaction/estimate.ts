import type { Block, Turn } from "@meridian/contracts/threads";
import {
  type GenerateRequest,
  PDF_PAGE_TOKENS,
  type TokenizerFamily,
} from "@meridian-flow/runtime/gateway";

const encoder = new TextEncoder();
export const IMAGE_PART_TOKEN_ESTIMATE = 1_600;
export const FILE_PART_TOKEN_ESTIMATE = 10_000;
type CjkScript = "han" | "kana" | "hangul";
type CjkScriptRates = Record<CjkScript, number>;

const uniformRate = (rate: number): CjkScriptRates => ({ han: rate, kana: rate, hangul: rate });

// Tokenizers price Han, kana and Hangul very differently. A family with no per-script
// evidence uses one rate for all three.
export const CJK_CODE_POINT_TOKEN_RATES: Record<TokenizerFamily, CjkScriptRates> = {
  anthropic: uniformRate(1.4),
  o200k: uniformRate(1.1),
  gemini: uniformRate(0.85),
  deepseek: { han: 0.8, kana: 1.2, hangul: 1.3 },
};

// Bytes per token for everything that is not CJK, kept below each family's measured
// density so the estimate never undercounts.
export const BYTES_PER_TOKEN: Record<TokenizerFamily, number> = {
  anthropic: 2.0,
  o200k: 3.0,
  gemini: 2.4,
  deepseek: 2.9,
};

function encodedBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value) ?? "").byteLength;
}

function tokensForBytes(bytes: number, tokenizer: TokenizerFamily): number {
  return Math.ceil(bytes / BYTES_PER_TOKEN[tokenizer]);
}

function cjkScript(point: number): CjkScript | null {
  if ((point >= 0x3040 && point <= 0x30ff) || (point >= 0x31f0 && point <= 0x31ff)) return "kana";
  if (point >= 0xac00 && point <= 0xd7af) return "hangul";
  if (
    (point >= 0x2e80 && point <= 0x9fff) ||
    (point >= 0xf900 && point <= 0xfaff) ||
    (point >= 0x20000 && point <= 0x3134f)
  )
    return "han";
  return null;
}

function textTokens(text: string, tokenizer: TokenizerFamily): number {
  const rates = CJK_CODE_POINT_TOKEN_RATES[tokenizer];
  let cjkBytes = 0;
  let cjkTokens = 0;
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    const script = cjkScript(point);
    if (script) {
      // Every CJK code point (>= 0x2e80) encodes to 3 UTF-8 bytes in BMP or 4 bytes above it.
      cjkBytes += point <= 0xffff ? 3 : 4;
      cjkTokens += rates[script];
    }
  }
  const bytes = encoder.encode(text).byteLength;
  return tokensForBytes(bytes - cjkBytes, tokenizer) + cjkTokens;
}

function blankStrings(value: unknown): unknown {
  if (typeof value === "string") return "";
  if (Array.isArray(value)) return value.map(blankStrings);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, blankStrings(entry)]),
    );
  }
  return value;
}

function stringTokens(value: unknown, tokenizer: TokenizerFamily): number {
  if (typeof value === "string") return textTokens(value, tokenizer);
  if (Array.isArray(value))
    return value.reduce((sum, entry) => sum + stringTokens(entry, tokenizer), 0);
  if (value !== null && typeof value === "object") {
    return Object.values(value).reduce((sum, entry) => sum + stringTokens(entry, tokenizer), 0);
  }
  return 0;
}

export function estimateModelJsonTokens(value: unknown, tokenizer: TokenizerFamily): number {
  return Math.ceil(
    stringTokens(value, tokenizer) + tokensForBytes(encodedBytes(blankStrings(value)), tokenizer),
  );
}

export function estimateModelPartTokens(part: unknown, tokenizer: TokenizerFamily): number {
  if (part === null || typeof part !== "object" || Array.isArray(part))
    return estimateModelJsonTokens(part, tokenizer);

  const record = part as Record<string, unknown>;
  if (record.type === "image") {
    const { data: _payload, ...withoutPayload } = record;
    return IMAGE_PART_TOKEN_ESTIMATE + estimateModelJsonTokens(withoutPayload, tokenizer);
  }
  if (record.type === "media" && !("ref" in record)) {
    const { source, ...rest } = record as { source?: object } & Record<string, unknown>;
    const {
      data: _payload,
      url: _link,
      ...sourceWithoutPayload
    } = (source ?? {}) as Record<string, unknown>;
    const fixed =
      typeof record.mediaType === "string" && record.mediaType.startsWith("image/")
        ? IMAGE_PART_TOKEN_ESTIMATE
        : typeof record.pageCount === "number"
          ? record.pageCount * PDF_PAGE_TOKENS
          : FILE_PART_TOKEN_ESTIMATE;
    return fixed + estimateModelJsonTokens({ ...rest, source: sourceWithoutPayload }, tokenizer);
  }
  return estimateModelJsonTokens(record, tokenizer);
}

function blockModelPart(block: Block): unknown {
  const content =
    block.content !== null && typeof block.content === "object" && !Array.isArray(block.content)
      ? (block.content as Record<string, unknown>)
      : {};
  switch (block.blockType) {
    case "text":
      return {
        type: "text",
        text:
          block.textContent ??
          (typeof content.text === "string"
            ? content.text
            : typeof block.content === "string"
              ? block.content
              : ""),
      };
    case "reasoning":
      return {
        type: "reasoning",
        ...content,
        text: typeof content.text === "string" ? content.text : (block.textContent ?? ""),
      };
    case "media":
    case "tool_use":
    case "tool_result":
      return { type: block.blockType, ...content };
    default:
      return { type: block.blockType, content: block.content };
  }
}

export function estimateTurnTokens(
  turn: Turn,
  blocks: readonly Block[],
  tokenizer: TokenizerFamily,
): number {
  const { elisions: _elisions, ...metadata } = (turn.metadata ?? {}) as Record<string, unknown>;
  const headerTokens = estimateModelJsonTokens(
    { role: turn.role, metadata: turn.role === "compaction" ? metadata : turn.metadata },
    tokenizer,
  );
  return (
    headerTokens +
    blocks.reduce(
      (sum, block) => sum + estimateModelPartTokens(blockModelPart(block), tokenizer),
      0,
    )
  );
}

function messageTokens(
  message: GenerateRequest["messages"][number],
  tokenizer: TokenizerFamily,
): number {
  const { content, ...envelope } = message;
  return (
    estimateModelJsonTokens(envelope, tokenizer) +
    content.reduce((sum, part) => sum + estimateModelPartTokens(part, tokenizer), 0)
  );
}

function messagesTokens(messages: GenerateRequest["messages"], tokenizer: TokenizerFamily): number {
  return messages.reduce((sum, message) => sum + messageTokens(message, tokenizer), 0);
}

export function estimateRequestTokens(input: {
  tokenizer: TokenizerFamily;
  request: Pick<GenerateRequest, "messages"> & Partial<Pick<GenerateRequest, "tools">>;
  baseline: { inputTokens: number; messageCount: number } | null;
}): number {
  if (input.baseline) {
    const messageCount = Math.max(0, Math.floor(input.baseline.messageCount));
    return (
      Math.max(0, input.baseline.inputTokens) +
      messagesTokens(input.request.messages.slice(messageCount), input.tokenizer)
    );
  }

  return (
    messagesTokens(input.request.messages, input.tokenizer) +
    estimateModelJsonTokens({ tools: input.request.tools ?? [] }, input.tokenizer)
  );
}
