import * as loroWeb from "loro-crdt/web";
import wasmUrl from "loro-crdt/web/loro_wasm_bg.wasm?url";

type LoroWebInit = (options: { module_or_path: string }) => Promise<unknown>;

// Top-level await keeps every static import of `loro-crdt` in lazy browser chunks
// initialized against one WASM instance (`instanceof LoroMap` depends on it).
await (loroWeb as unknown as { default: LoroWebInit }).default({ module_or_path: wasmUrl });

export * from "loro-crdt/web";
