const LOCAL_ORIGIN = "http://local.invalid";

/** A return path from a query string, kept only when it stays on this site. */
export function localPath(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("/")) return null;
  try {
    const resolved = new URL(value, LOCAL_ORIGIN);
    if (resolved.origin !== LOCAL_ORIGIN) return null;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return null;
  }
}
