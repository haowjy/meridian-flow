export type CommitAuthor = { turn: string } | { press: string };

export function commitMessage(by: CommitAuthor | undefined, draft: boolean): string | undefined {
  if (!by) return undefined;
  return JSON.stringify(draft ? { by, draft: true } : { by });
}

export function readCommitMessage(message: string | undefined): {
  by?: CommitAuthor;
  draft: boolean;
} {
  if (!message?.startsWith("{")) return { draft: false };
  let said: unknown;
  try {
    said = JSON.parse(message);
  } catch {
    return { draft: false };
  }
  if (typeof said !== "object" || said === null) return { draft: false };
  const { by, draft } = said as { by?: unknown; draft?: unknown };
  const where = { draft: draft === true };
  if (typeof by !== "object" || by === null) return where;
  const { turn, press } = by as { turn?: unknown; press?: unknown };
  if (typeof turn === "string") return { by: { turn }, ...where };
  if (typeof press === "string") return { by: { press }, ...where };
  return where;
}
