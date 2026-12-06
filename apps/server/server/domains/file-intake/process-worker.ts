const OOM_PATTERN = /out of memory|allocation failed|unable to grow|cannot allocate memory/i;

export function isOutOfMemoryError(error: unknown): boolean {
  return error instanceof Error && OOM_PATTERN.test(error.message);
}

export function serveProcessWorker<In, Out>(handle: (input: In) => Promise<Out>): void {
  // Exit immediately if the parent dies (including SIGKILL) so children never linger as orphans.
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
