const OOM_PATTERN = /out of memory|allocation failed|unable to grow|cannot allocate memory/i;

export function isOutOfMemoryError(error: unknown): boolean {
  return error instanceof Error && OOM_PATTERN.test(error.message);
}

export function serveProcessWorker<In, Out>(handle: (input: In) => Promise<Out>): void {
  // Exit when the parent dies (including SIGKILL). A job stuck in synchronous code blocks this
  // event, so such a child lingers until its job returns; the parent's timeout can't reach it.
  process.on("disconnect", () => process.exit(0));
  process.on("message", async ({ id, input }: { id: number; input: In }) => {
    const reply = await handle(input);
    if (!process.connected) return;
    try {
      process.send?.({ id, reply });
    } catch {
      process.exit(0);
    }
  });
}
