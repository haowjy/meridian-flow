import type { Extension as FromMarkdownExtension } from "mdast-util-from-markdown";
import type { Options as ToMarkdownExtension } from "mdast-util-to-markdown";
import type { Processor } from "unified";

export type Code = number | null;
export type State = (code: Code) => State | undefined;
export interface Effects {
  enter(type: string): unknown;
  exit(type: string): unknown;
  consume(code: Code): void;
  check(construct: Construct, ok: State, nok?: State): State;
}
export interface TokenizeContext {
  parser: { lazy: Record<number, boolean | undefined> };
  now(): { line: number; column: number; offset: number };
}
export type Tokenizer = (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State;
export interface Construct {
  name?: string;
  partial?: boolean;
  concrete?: boolean;
  add?: "before" | "after";
  tokenize: Tokenizer;
}
export interface MicromarkExtension {
  flow?: Record<number, Construct | Construct[]>;
  text?: Record<number, Construct | Construct[]>;
}

export type CommentSyntax = "html" | "obsidian";

export interface MdastCommentBlock {
  type: "commentBlock";
  syntax: CommentSyntax;
  value: string;
}

export interface MdastInlineComment {
  type: "inlineComment";
  syntax: CommentSyntax;
  value: string;
}

export function commentSyntax(value: unknown): CommentSyntax {
  return value === "obsidian" ? "obsidian" : "html";
}

export function extractCommentText(rawInner: string): string {
  const normalized = rawInner.replace(/\r\n?/g, "\n");
  if (!normalized.includes("\n")) {
    if (/^[ \t]*$/.test(normalized)) return "";
    let out = normalized;
    if (out.startsWith(" ")) out = out.slice(1);
    if (out.endsWith(" ")) out = out.slice(0, -1);
    return out;
  }
  let out = normalized;
  if (out.startsWith("\n") || out.startsWith(" ")) out = out.slice(1);
  if (out.endsWith("\n") || out.endsWith(" ")) out = out.slice(0, -1);
  return out;
}

export function formatComment(text: string, syntax: CommentSyntax, block: boolean): string {
  const open = syntax === "obsidian" ? "%%" : "<!--";
  const close = syntax === "obsidian" ? "%%" : "-->";
  if (text.length === 0) return `${open} ${close}`;
  if (block && text.includes("\n")) return `${open}\n${text}\n${close}`;
  return `${open} ${text} ${close}`;
}

function isLineEnding(code: Code): boolean {
  return code !== null && code < -2;
}

function isSpace(code: Code): boolean {
  return code === -2 || code === -1 || code === 32;
}

const HTML_OPEN = [60, 33, 45, 45] as const; // <!--
const HTML_CLOSE = [45, 45, 62] as const; // -->
const OBSIDIAN_DELIM = [37, 37] as const; // %%

function makeSequenceCheck(codes: readonly number[]): Construct {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      let index = 0;
      const start: State = (code) => {
        if (code !== codes[0]) return nok(code);
        effects.enter("commentCheck");
        effects.consume(code);
        index = 1;
        return index === codes.length ? done : step;
      };
      const step: State = (code) => {
        if (code !== codes[index]) {
          effects.exit("commentCheck");
          return nok(code);
        }
        effects.consume(code);
        index += 1;
        return index === codes.length ? done : step;
      };
      const done: State = (code) => {
        effects.exit("commentCheck");
        return ok(code);
      };
      return start;
    },
  };
}

const closeHtmlCheck = makeSequenceCheck(HTML_CLOSE);
const closeObsidianCheck = makeSequenceCheck(OBSIDIAN_DELIM);
export const openHtmlCommentCheck = makeSequenceCheck(HTML_OPEN);

function makeCommentBlockConstruct(syntax: CommentSyntax): Construct {
  const openCodes = syntax === "obsidian" ? OBSIDIAN_DELIM : HTML_OPEN;
  const closeCodes = syntax === "obsidian" ? OBSIDIAN_DELIM : HTML_CLOSE;
  const closeCheck = syntax === "obsidian" ? closeObsidianCheck : closeHtmlCheck;
  const blockToken = syntax === "obsidian" ? "commentBlockObsidian" : "commentBlockHtml";

  const tokenize: Tokenizer = function (this: TokenizeContext, effects, ok, nok) {
    let openIndex = 0;
    let closeIndex = 0;
    let inData = false;

    const closeData = () => {
      if (inData) {
        effects.exit("commentBlockData");
        inData = false;
      }
    };

    const start: State = (code) => {
      if (code !== openCodes[0]) return nok(code);
      effects.enter(blockToken as never);
      effects.enter("commentOpen" as never);
      effects.consume(code);
      openIndex = 1;
      return matchOpen;
    };

    const matchOpen: State = (code) => {
      if (code !== openCodes[openIndex]) return nok(code);
      effects.consume(code);
      openIndex += 1;
      if (openIndex < openCodes.length) return matchOpen;
      effects.exit("commentOpen" as never);
      return body;
    };

    const lineStart: State = (code) => {
      if (this.parser.lazy[this.now().line]) return nok(code);
      if (code === null) return nok(code);
      if (isLineEnding(code)) {
        effects.enter("commentLineEnding" as never);
        effects.enter("lineEnding");
        effects.consume(code);
        effects.exit("lineEnding");
        effects.exit("commentLineEnding" as never);
        return lineStart;
      }
      return body(code);
    };

    const body: State = (code) => {
      if (code === null) {
        closeData();
        return nok(code);
      }
      if (isLineEnding(code)) {
        closeData();
        effects.enter("commentLineEnding" as never);
        effects.enter("lineEnding");
        effects.consume(code);
        effects.exit("lineEnding");
        effects.exit("commentLineEnding" as never);
        return lineStart;
      }
      if (code === closeCodes[0]) {
        return effects.check(closeCheck, atClose, consumeChar)(code);
      }
      return consumeChar(code);
    };

    const consumeChar: State = (code) => {
      if (!inData) {
        effects.enter("commentBlockData" as never);
        inData = true;
      }
      effects.consume(code);
      return body;
    };

    const atClose: State = (code) => {
      closeData();
      effects.enter("commentClose" as never);
      closeIndex = 0;
      return matchClose(code);
    };

    const matchClose: State = (code) => {
      effects.consume(code);
      closeIndex += 1;
      if (closeIndex < closeCodes.length) return matchClose;
      effects.exit("commentClose" as never);
      return afterClose;
    };

    const afterClose: State = (code) => {
      if (isSpace(code)) {
        effects.consume(code);
        return afterClose;
      }
      if (code === null || isLineEnding(code)) {
        effects.exit(blockToken as never);
        return ok(code);
      }
      return nok(code);
    };

    return start;
  };

  return {
    name: blockToken,
    concrete: true,
    tokenize,
  };
}

function makeInlineCommentConstruct(syntax: CommentSyntax): Construct {
  const openCodes = syntax === "obsidian" ? OBSIDIAN_DELIM : HTML_OPEN;
  const closeCodes = syntax === "obsidian" ? OBSIDIAN_DELIM : HTML_CLOSE;
  const closeCheck = syntax === "obsidian" ? closeObsidianCheck : closeHtmlCheck;
  const inlineToken = syntax === "obsidian" ? "inlineCommentObsidian" : "inlineCommentHtml";

  const tokenize: Tokenizer = (effects, ok, nok) => {
    let openIndex = 0;
    let closeIndex = 0;
    let inData = false;

    const closeData = () => {
      if (inData) {
        effects.exit("inlineCommentData");
        inData = false;
      }
    };

    const start: State = (code) => {
      if (code !== openCodes[0]) return nok(code);
      effects.enter(inlineToken as never);
      effects.enter("commentOpen" as never);
      effects.consume(code);
      openIndex = 1;
      return matchOpen;
    };

    const matchOpen: State = (code) => {
      if (code !== openCodes[openIndex]) return nok(code);
      effects.consume(code);
      openIndex += 1;
      if (openIndex < openCodes.length) return matchOpen;
      effects.exit("commentOpen" as never);
      return body;
    };

    const body: State = (code) => {
      if (code === null) {
        closeData();
        return nok(code);
      }
      if (isLineEnding(code)) {
        closeData();
        effects.enter("commentLineEnding" as never);
        effects.enter("lineEnding");
        effects.consume(code);
        effects.exit("lineEnding");
        effects.exit("commentLineEnding" as never);
        return body;
      }
      if (code === closeCodes[0]) {
        return effects.check(closeCheck, atClose, consumeChar)(code);
      }
      return consumeChar(code);
    };

    const consumeChar: State = (code) => {
      if (!inData) {
        effects.enter("inlineCommentData" as never);
        inData = true;
      }
      effects.consume(code);
      return body;
    };

    const atClose: State = (code) => {
      closeData();
      effects.enter("commentClose" as never);
      closeIndex = 0;
      return matchClose(code);
    };

    const matchClose: State = (code) => {
      effects.consume(code);
      closeIndex += 1;
      if (closeIndex < closeCodes.length) return matchClose;
      effects.exit("commentClose" as never);
      effects.exit(inlineToken as never);
      return ok;
    };

    return start;
  };

  return {
    name: inlineToken,
    tokenize,
  };
}

const commentBlockHtml = makeCommentBlockConstruct("html");
const commentBlockObsidian = makeCommentBlockConstruct("obsidian");
const inlineCommentHtml = makeInlineCommentConstruct("html");
const inlineCommentObsidian = makeInlineCommentConstruct("obsidian");

function commentMicromarkExtension(): MicromarkExtension {
  return {
    flow: {
      60: { ...commentBlockHtml, add: "before" },
      37: { ...commentBlockObsidian, add: "before" },
    },
    text: {
      60: { ...inlineCommentHtml, add: "before" },
      37: { ...inlineCommentObsidian, add: "before" },
    },
  };
}

function commentFromMarkdownExtension(): FromMarkdownExtension {
  type CommentCompileContext = {
    data: { commentNode?: MdastCommentBlock | MdastInlineComment };
    enter: (node: MdastCommentBlock | MdastInlineComment, token: unknown) => void;
    exit: (token: unknown) => void;
    buffer: () => void;
    resume: () => string;
    sliceSerialize: (token: unknown) => string;
  };

  const enterBlock = (syntax: CommentSyntax) =>
    function (this: CommentCompileContext, token: unknown) {
      const node: MdastCommentBlock = { type: "commentBlock", syntax, value: "" };
      this.enter(node, token);
      this.data.commentNode = node;
      this.buffer();
    };

  const enterInline = (syntax: CommentSyntax) =>
    function (this: CommentCompileContext, token: unknown) {
      const node: MdastInlineComment = { type: "inlineComment", syntax, value: "" };
      this.enter(node, token);
      this.data.commentNode = node;
      this.buffer();
    };

  const exitComment = function (this: CommentCompileContext, token: unknown) {
    this.resume();
    const node = this.data.commentNode;
    if (node) {
      node.value = extractCommentText(node.value);
      this.data.commentNode = undefined;
    }
    this.exit(token);
  };

  const appendData = function (this: CommentCompileContext, token: unknown) {
    const node = this.data.commentNode;
    if (node) node.value += this.sliceSerialize(token);
  };

  const appendNewline = function (this: CommentCompileContext) {
    const node = this.data.commentNode;
    if (node) node.value += "\n";
  };

  return {
    enter: {
      commentBlockHtml: enterBlock("html") as never,
      commentBlockObsidian: enterBlock("obsidian") as never,
      inlineCommentHtml: enterInline("html") as never,
      inlineCommentObsidian: enterInline("obsidian") as never,
    },
    exit: {
      commentBlockHtml: exitComment as never,
      commentBlockObsidian: exitComment as never,
      inlineCommentHtml: exitComment as never,
      inlineCommentObsidian: exitComment as never,
      commentBlockData: appendData as never,
      inlineCommentData: appendData as never,
      commentLineEnding: appendNewline as never,
    },
  };
}

function commentToMarkdownExtension(): ToMarkdownExtension {
  return {
    handlers: {
      commentBlock(node: MdastCommentBlock) {
        return formatComment(node.value, commentSyntax(node.syntax), true);
      },
      inlineComment(node: MdastInlineComment) {
        return formatComment(node.value, commentSyntax(node.syntax), false);
      },
    } as never,
  };
}

export function remarkComments(this: Processor): void {
  const data = this.data() as {
    micromarkExtensions?: MicromarkExtension[];
    fromMarkdownExtensions?: FromMarkdownExtension[];
    toMarkdownExtensions?: ToMarkdownExtension[];
  };
  data.micromarkExtensions ??= [];
  data.fromMarkdownExtensions ??= [];
  data.toMarkdownExtensions ??= [];
  data.micromarkExtensions.push(commentMicromarkExtension());
  data.fromMarkdownExtensions.push(commentFromMarkdownExtension());
  data.toMarkdownExtensions.push(commentToMarkdownExtension());
}

/**
 * Prevent CommonMark's `htmlFlow` rule 2 from swallowing the rest of the
 * document when a line-opening `<!--` has no closing `-->` anywhere after it.
 */
export function protectUnclosedHtmlComments(text: string): string {
  if (!text.includes("<!--")) return text;
  const lastOpen = text.lastIndexOf("<!--");
  const lastClose = text.lastIndexOf("-->");
  if (lastClose > lastOpen) return text;

  const lines = text.split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let offset = 0;
  let changed = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const lineStart = offset;
    offset += line.length + 1;

    const stripped = line.replace(/^[\t ]*(?:(?:>[\t ]*)|(?:[-+*][\t ]+)|(?:\d+[.)][\t ]+))*/, "");
    if (fenceChar) {
      const closeMatch = stripped.match(/^(`{3,}|~{3,})[\t ]*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const openMatch = stripped.match(/^(`{3,}|~{3,})/);
    if (openMatch) {
      fenceChar = openMatch[1][0] as "`" | "~";
      fenceLen = openMatch[1].length;
      continue;
    }

    if (stripped.startsWith("<!--")) {
      const openPos = lineStart + (line.length - stripped.length);
      if (text.indexOf("-->", openPos + 4) === -1) {
        const prefixLen = line.length - stripped.length;
        lines[i] = `${line.slice(0, prefixLen)}\\${stripped}`;
        changed = true;
      }
    }
  }
  return changed ? lines.join("\n") : text;
}
