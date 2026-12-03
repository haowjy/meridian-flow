import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";

export const UPSTREAM_COORDINATE = "upstream";

export function baselineReader(store: AgentRevisionStore) {
  const reads = new Map<string, Promise<Record<string, string> | undefined>>();
  return (digest: string | undefined) => {
    if (!digest) return Promise.resolve(undefined);
    const cached = reads.get(digest);
    if (cached) return cached;
    const read = store
      .readSourceByDigest(UPSTREAM_COORDINATE, digest)
      .then((source) => source?.files);
    reads.set(digest, read);
    return read;
  };
}
