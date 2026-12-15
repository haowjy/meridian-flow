import { Tokenizer } from "@huggingface/tokenizers";
import { extractMeldHotspots, poolMeldScore, reconstructUtf16Offsets } from "./meld-math";
import { cacheKeyUrl, MELD_MODEL_SPEC } from "./model-spec";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol";

type OrtModule = typeof import("onnxruntime-web/jspi");
type OrtSession = Awaited<ReturnType<OrtModule["InferenceSession"]["create"]>>;

let ortMod: OrtModule | null = null;
let session: OrtSession | null = null;
let tokenizer: Tokenizer | null = null;
let attachedPort: MessagePort | null = null;

class FilesMissingError extends Error {}

function post(message: WorkerResponse): void {
  if (attachedPort) {
    attachedPort.postMessage(message);
  } else {
    self.postMessage(message);
  }
}

async function handleInit(req: Extract<WorkerRequest, { type: "init" }>): Promise<void> {
  const t0 = performance.now();

  if (session) {
    await session.release?.().catch(() => {});
    session = null;
  }

  // `caches.open` would create an empty store; an evicted install must read as missing.
  if (!(await caches.has(req.cacheName))) {
    throw new FilesMissingError("MELD model files missing from Cache API");
  }
  const cache = await caches.open(req.cacheName);
  const [tokJsonRes, tokCfgRes, onnxRes, dataRes] = await Promise.all([
    cache.match(cacheKeyUrl("tokenizer.json")),
    cache.match(cacheKeyUrl("tokenizer_config.json")),
    cache.match(cacheKeyUrl("model.onnx")),
    cache.match(cacheKeyUrl("model.onnx_data")),
  ]);

  if (!tokJsonRes || !tokCfgRes || !onnxRes || !dataRes) {
    throw new FilesMissingError("MELD model files missing from Cache API");
  }

  const [tokJson, tokCfg, graphBuf] = await Promise.all([
    tokJsonRes.json(),
    tokCfgRes.json(),
    onnxRes.arrayBuffer(),
  ]);
  tokenizer = new Tokenizer(tokJson, tokCfg);

  const hasJspi = typeof (WebAssembly as { Suspending?: unknown }).Suspending === "function";
  const useJspi = req.tier === "gpu" && hasJspi;

  const ort: OrtModule =
    req.tier === "gpu"
      ? useJspi
        ? ((await import("onnxruntime-web/jspi")) as OrtModule)
        : ((await import("onnxruntime-web/webgpu")) as unknown as OrtModule)
      : ((await import("onnxruntime-web/wasm")) as unknown as OrtModule);
  ortMod = ort;

  ort.env.wasm.wasmPaths = new URL(req.ortWasmBasePath, self.location.origin).href;
  // Tier 1 forces numThreads = 1 to prevent Safari 27.2 worker pthread deadlock and
  // avoid wasted helper threads on Chrome; Tier 2 uses the caller's thread count.
  ort.env.wasm.numThreads = req.tier === "gpu" ? 1 : req.threads;

  // JSPI + Blob streams external weights on demand (~2.18 GB peak vs 3.20 GB);
  // WASM CPU EP reads a Uint8Array directly (~1.96 GB peak).
  const externalDataPayload =
    req.tier === "gpu" ? await dataRes.blob() : new Uint8Array(await dataRes.arrayBuffer());

  session = await ort.InferenceSession.create(new Uint8Array(graphBuf), {
    executionProviders: [req.tier === "gpu" ? "webgpu" : "wasm"],
    externalData: [{ path: "model.onnx_data", data: externalDataPayload }],
    graphOptimizationLevel: "all",
  });

  if (req.tier === "gpu") {
    const gpuDevice = (
      ort.env as { webgpu?: { device?: { lost?: Promise<{ message?: string }> } } }
    ).webgpu?.device;
    if (gpuDevice?.lost) {
      void gpuDevice.lost.then((info) => {
        post({ type: "device-lost", reason: info?.message || "WebGPU device lost" });
      });
    }
  }

  const loadMs = performance.now() - t0;

  // Mandatory warmup dummy inference before reporting ready.
  const tw0 = performance.now();
  const warmupIds = new BigInt64Array([
    BigInt(MELD_MODEL_SPEC.clsId),
    1000n,
    1001n,
    1002n,
    1003n,
    1004n,
    1005n,
    BigInt(MELD_MODEL_SPEC.sepId),
  ]);
  const warmupMask = new BigInt64Array(warmupIds.length).fill(1n);
  const warmupOut = await session.run(
    {
      input_ids: new ort.Tensor("int64", warmupIds, [1, warmupIds.length]),
      attention_mask: new ort.Tensor("int64", warmupMask, [1, warmupMask.length]),
    },
    ["c_tok"],
  );
  warmupOut.c_tok?.dispose?.();
  const warmupMs = performance.now() - tw0;

  post({ id: req.id, type: "init-ok", jspi: useJspi, loadMs, warmupMs });
}

async function handleScore(req: Extract<WorkerRequest, { type: "score" }>): Promise<void> {
  if (!session || !tokenizer || !ortMod) {
    throw new Error("MELD worker not initialized");
  }
  const t0 = performance.now();
  const enc = tokenizer.encode(req.canonicalText, { add_special_tokens: false });
  const truncated = enc.ids.length > req.maxTokens;
  const ids = truncated ? enc.ids.slice(0, req.maxTokens) : enc.ids;
  const tokens = truncated ? enc.tokens.slice(0, req.maxTokens) : enc.tokens;

  if (ids.length === 0) {
    post({
      id: req.id,
      type: "score-ok",
      score: 0,
      truncated: false,
      canonicalHotspots: [],
      ms: performance.now() - t0,
    });
    return;
  }

  const n = ids.length + 2;
  const input = new BigInt64Array(n);
  input[0] = BigInt(MELD_MODEL_SPEC.clsId);
  for (let i = 0; i < ids.length; i++) input[i + 1] = BigInt(ids[i]!);
  input[n - 1] = BigInt(MELD_MODEL_SPEC.sepId);
  const mask = new BigInt64Array(n).fill(1n);

  const out = await session.run(
    {
      input_ids: new ortMod.Tensor("int64", input, [1, n]),
      attention_mask: new ortMod.Tensor("int64", mask, [1, n]),
    },
    ["c_tok"],
  );
  const cTokRaw = out.c_tok?.data as Float32Array | undefined;
  if (!cTokRaw) {
    throw new Error("MELD inference returned no c_tok tensor");
  }
  const contentScores = new Float32Array(ids.length);
  for (let i = 0; i < ids.length; i++) contentScores[i] = cTokRaw[i + 1]!;
  out.c_tok?.dispose?.();

  const score = poolMeldScore(contentScores, MELD_MODEL_SPEC.rho);
  const offsets = reconstructUtf16Offsets(req.canonicalText, tokens, truncated);
  const canonicalHotspots =
    offsets.length === ids.length
      ? extractMeldHotspots(req.canonicalText, offsets, contentScores)
      : [];

  post({
    id: req.id,
    type: "score-ok",
    score,
    truncated,
    canonicalHotspots,
    ms: performance.now() - t0,
  });
}

async function handleDispose(req: Extract<WorkerRequest, { type: "dispose" }>): Promise<void> {
  if (session) {
    await session.release?.().catch(() => {});
    session = null;
  }
  tokenizer = null;
  post({ id: req.id, type: "dispose-ok" });
}

async function dispatch(message: WorkerRequest): Promise<void> {
  try {
    switch (message.type) {
      case "init":
        await handleInit(message);
        break;
      case "score":
        await handleScore(message);
        break;
      case "dispose":
        await handleDispose(message);
        break;
    }
  } catch (err) {
    post({
      id: message.id,
      type: "error",
      message: err instanceof Error ? err.message : String(err),
      ...(err instanceof FilesMissingError ? { filesMissing: true as const } : {}),
    });
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest | { type: "attach-port" }>) => {
  const data = event.data;
  if (data && data.type === "attach-port" && event.ports[0]) {
    attachedPort = event.ports[0];
    attachedPort.onmessage = (portEvent: MessageEvent<WorkerRequest>) => {
      void dispatch(portEvent.data);
    };
    attachedPort.start();
    return;
  }
  void dispatch(data as WorkerRequest);
};
