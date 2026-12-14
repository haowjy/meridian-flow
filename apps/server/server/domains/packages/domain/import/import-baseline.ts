export const UPSTREAM_COORDINATE = "upstream";

export type BaselineLoader = (
  digest: string | undefined,
) => Promise<Record<string, string> | undefined>;
