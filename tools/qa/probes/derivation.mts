import type postgres from "postgres";

export async function waitForDerivation(
  sql: postgres.Sql,
  documentIds: readonly string[],
  timeoutMs = 15_000,
): Promise<void> {
  if (documentIds.length === 0) return;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const [row] = await sql<{ derived: number }[]>`
      SELECT count(*)::int AS derived
      FROM documents
      WHERE id = ANY(${documentIds}) AND size_bytes IS NOT NULL
    `;
    if ((row?.derived ?? 0) >= documentIds.length) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for document derivation (${row?.derived ?? 0}/${documentIds.length} derived after ${timeoutMs}ms)`,
      );
    }
    await new Promise((done) => setTimeout(done, 100));
  }
}
