import type { CanonicalHotspot } from "./meld-math";

type WorkerInitRequest = {
  id: number;
  type: "init";
  tier: "gpu" | "cpu";
  threads: number;
  cacheName: string;
  ortWasmBasePath: string;
};

type WorkerScoreRequest = {
  id: number;
  type: "score";
  canonicalText: string;
  maxTokens: number;
};

export type WorkerRequest = WorkerInitRequest | WorkerScoreRequest;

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
  | { id: number; type: "error"; message: string; filesMissing?: true }
  | { type: "device-lost"; reason: string };
