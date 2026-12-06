import { parentPort, workerData } from "node:worker_threads";
import { type BashRun, type FlowTree, runMiniBash } from "./mini-bash-fs.ts";

export type BashWorkerData = { command: string };

type Method = keyof FlowTree;
export type TreeCall = {
  [M in Method]: { type: "call"; id: number; method: M; args: Parameters<FlowTree[M]> };
}[Method];
export type WorkerMessage = TreeCall | { type: "done"; result: BashRun };
export type TreeReply =
  | { id: number; value: unknown }
  | { id: number; error: { message: string; code?: string } };

const port = parentPort as NonNullable<typeof parentPort>;
const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
let nextId = 0;

port.on("message", (reply: TreeReply) => {
  const waiter = pending.get(reply.id);
  if (!waiter) return;
  pending.delete(reply.id);
  if ("error" in reply)
    waiter.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
  else waiter.resolve(reply.value);
});

function call<M extends Method>(method: M, ...args: Parameters<FlowTree[M]>) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    port.postMessage({ type: "call", id, method, args } as TreeCall);
  }) as ReturnType<FlowTree[M]>;
}

const tree: FlowTree = {
  stat: (address) => call("stat", address),
  list: (address) => call("list", address),
  read: (address) => call("read", address),
  denial: (address, entry) => call("denial", address, entry),
  sameList: (from, to) => call("sameList", from, to),
};

const { command } = workerData as BashWorkerData;
port.postMessage({ type: "done", result: await runMiniBash(tree, command) } as WorkerMessage);
