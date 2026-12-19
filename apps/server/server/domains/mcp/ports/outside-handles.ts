import type { ThreadId } from "@meridian/contracts/runtime";

/**
 * Recorded outside chat handles (`ashen-vale/c14`, or `ashen-vale~2/c14` after a takeover).
 * Rows are never deleted or updated: resolution looks up the whole normalized handle here so a
 * slug changing hands never moves an existing chat's handle.
 */
export interface OutsideHandles {
  /** Records a handle for `threadId`, adding `~2`, `~3`, … when another chat already holds it. */
  record(input: { slug: string; ref: string; threadId: ThreadId }): Promise<string>;
  /** The chat id recorded for a normalized outside handle, or null. */
  resolve(handle: string): Promise<ThreadId | null>;
}
