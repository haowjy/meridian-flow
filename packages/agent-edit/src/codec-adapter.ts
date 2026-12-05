import type {
  DocumentLinkScope,
  MarkupCodec,
  ParsedContent,
  ParsedContentWithSpans,
  ParseOptions,
  PMNode,
  SerializedBlock,
} from "@meridian/markup";
export interface AgentEditCodec {
  readonly markup: MarkupCodec;
  readonly links: DocumentLinkScope;

  parse(content: string, options?: ParseOptions): ParsedContent;
  parseWithSpans(content: string, options?: ParseOptions): ParsedContentWithSpans;
  serialize(blocks: PMNode[]): string;
  serializeBlockBodies(blocks: readonly PMNode[]): SerializedBlock[];
}

/**
 * Parse is pure syntax and needs no scope; serializing does. Each command
 * takes the codec for its scope once at entry, after its host prepared the
 * scope, and passes that codec down.
 */
export interface AgentEditCodecFactory {
  readonly markup: MarkupCodec;
  parse(content: string): ParsedContent;
  parseWithSpans(content: string): ParsedContentWithSpans;
  forScope(links: DocumentLinkScope): AgentEditCodec;
}

export function createAgentEditCodecFactory(markup: MarkupCodec): AgentEditCodecFactory {
  return {
    markup,
    parse: (content) => markup.parse(content),
    parseWithSpans: (content) => markup.parseWithSpans(content),
    forScope: (links) => agentEditCodecForScope(markup, links),
  };
}

function agentEditCodecForScope(markup: MarkupCodec, links: DocumentLinkScope): AgentEditCodec {
  return {
    markup,
    links,
    parse: (content, options) => markup.parse(content, options),
    parseWithSpans: (content, options) => markup.parseWithSpans(content, options),
    serialize: (blocks) => markup.serialize(blocks, links),
    serializeBlockBodies: (blocks) => markup.serializeBlocks(blocks, links),
  };
}
