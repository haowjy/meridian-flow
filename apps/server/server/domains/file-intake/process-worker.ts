const OOM_PATTERN = /out of memory|allocation failed|unable to grow|cannot allocate memory/i;

export function isOutOfMemoryError(error: unknown): boolean {
  return error instanceof Error && OOM_PATTERN.test(error.message);
}

export function serveProcessWorker<In, Out>(handle: (input: In) => Promise<Out>): void {
  // Exit immediately if the parent dies (including SIGKILL) so children never linger as orphans.
  process.on("disconnect", () => process.exit(0));
  process.on(
    "message",
    async ({ id, input, timeoutMs }: { id: number; input: In; timeoutMs: number }) => {
      // Bound a busy child even if the parent dies with SIGKILL while a job is in flight.
      const deadline = setTimeout(() => process.exit(0), timeoutMs + 1000);
      try {
        const reply = await handle(input);
        if (!process.connected) process.exit(0);
        process.send?.({ id, reply });
      } catch {
        process.exit(0);
      } finally {
        clearTimeout(deadline);
      }
    },
  );
}
