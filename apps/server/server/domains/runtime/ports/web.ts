import type { WebFetchResult, WebPageSource } from "@meridian/contracts/threads";
import type { placeMedia } from "@meridian-flow/runtime/gateway";
import type {
  ReadOutcome,
  SearchOutcome,
  SearchRequest,
  WebReader,
} from "@meridian-flow/runtime/web";

export interface GivenAddresses {
  add(threadId: string, urls: readonly string[]): Promise<void>;
  find(threadId: string, canonicalUrl: string): Promise<string | null>;
}

export interface WebPort extends WebReader {
  search(input: SearchRequest, signal?: AbortSignal): Promise<SearchOutcome>;
}

export interface WebSelection {
  section?: string;
  range?: number | [number, number];
  find?: string;
}

export type WebSnapshot =
  | { source: WebPageSource; markdown: string }
  | { file: Extract<WebFetchResult, { kind: "file" }>; markdown: string };

export interface WebContentPort {
  get(threadId: string, url: string, view: "main" | "whole"): Promise<WebSnapshot | null>;
  put(threadId: string, url: string, view: "main" | "whole", snapshot: WebSnapshot): Promise<void>;
  page(snapshot: WebSnapshot, selection: WebSelection): WebFetchResult;
  file(
    threadId: string,
    url: string,
    file: Extract<ReadOutcome, { kind: "file" }>,
    model: Parameters<typeof placeMedia>[0] | undefined,
    selection: WebSelection,
  ): Promise<{
    result: WebFetchResult;
    addresses: string[];
    snapshot?: WebSnapshot;
  }>;
}
