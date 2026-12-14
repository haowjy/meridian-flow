import type { Extension as FromMarkdownExtension } from "mdast-util-from-markdown";
import type { Options as ToMarkdownExtension } from "mdast-util-to-markdown";
import { htmlFlow } from "micromark-core-commonmark";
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
  disable?: { null?: string[] };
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
  // Neither syntax can escape its own closer, so a comment holding it is written in the other one.
  const written =
    syntax === "html" && text.includes("-->") && !text.includes("%%")
      ? "obsidian"
      : syntax === "obsidian" && text.includes("%%")
        ? "html"
        : syntax;
  const open = written === "obsidian" ? "%%" : "<!--";
  const close = written === "obsidian" ? "%%" : "-->";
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
const openHtmlCommentCheck = makeSequenceCheck(HTML_OPEN);

/** Make a `<`-keyed construct decline at `<!--`, which the comment constructs own. */
export function refuseHtmlCommentOpen(construct: Construct): Construct {
  const original = construct.tokenize;
  const tokenize: Tokenizer = function (effects, ok, nok) {
    const start = original.call(this, effects, ok, nok);
    return (code) => effects.check(openHtmlCommentCheck, nok, start)(code);
  };
  return { ...construct, tokenize };
}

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

    // A flow comment owns its line only when nothing but whitespace follows the close.
    const afterClose: State = (code) => {
      if (isSpace(code)) {
        effects.enter("whitespace");
        return trailingSpace(code);
      }
      return lineEnd(code);
    };

    const trailingSpace: State = (code) => {
      if (isSpace(code)) {
        effects.consume(code);
        return trailingSpace;
      }
      effects.exit("whitespace");
      return lineEnd(code);
    };

    const lineEnd: State = (code) => {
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
    // Literal `%%` in prose would read back as an Obsidian comment opener.
    unsafe: [{ character: "%", after: "%" }],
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

// CommonMark's htmlFlow claims every line that opens with `<!--`, through the line holding `-->` or
// to the end of the document when none does. Such a line is a comment block or a paragraph opening
// with an inline comment, so htmlFlow is swapped for a copy that declines there. MDX disables
// htmlFlow itself and uses `remarkComments` alone.
const htmlFlowOutsideComments: Construct = {
  ...refuseHtmlCommentOpen(htmlFlow as unknown as Construct),
  name: "htmlFlowOutsideComments",
};

/** `remarkComments` for CommonMark parsers, where raw HTML flow would otherwise own `<!--` lines. */
export function remarkMarkdownComments(this: Processor): void {
  remarkComments.call(this);
  (this.data() as { micromarkExtensions: MicromarkExtension[] }).micromarkExtensions.push({
    disable: { null: ["htmlFlow"] },
    flow: { 60: htmlFlowOutsideComments },
  });
}
