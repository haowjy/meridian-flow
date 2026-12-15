import type { CanonicalHotspot } from "./meld-math";

export type WorkerInitRequest = {
  id: number;
  type: "init";
  tier: "gpu" | "cpu";
  threads: number;
  cacheName: string;
  ortWasmBasePath: string;
};

export type WorkerScoreRequest = {
  id: number;
  type: "score";
  canonicalText: string;
  maxTokens: number;
};

export type WorkerDisposeRequest = {
  id: number;
  type: "dispose";
};

export type WorkerRequest = WorkerInitRequest | WorkerScoreRequest | WorkerDisposeRequest;

export type WorkerResponse =
  | { id: number; type: "init-ok"; jspi: boolean; loadMs: number; warmupMs: number }
  | {
      id: number;
      type: "score-ok";
      score: number;
      truncated: boolean;
      canonicalHotspots: CanonicalHotspot[];
      ms: number;
    }
  | { id: number; type: "dispose-ok" }
  | { id: number; type: "error"; message: string; filesMissing?: true }
  | { type: "device-lost"; reason: string };
