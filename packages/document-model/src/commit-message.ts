export type TurnAuthor = { turn: string };
export type CommitAuthor = TurnAuthor | { press: string };

export function commitMessage(by: CommitAuthor | undefined, draft: boolean): string | undefined {
  if (!by) return undefined;
  return JSON.stringify({ by, draft });
}

export function readCommitMessage(message: string | undefined): {
  by?: CommitAuthor;
  draft?: boolean;
} {
  if (!message?.startsWith("{")) return {};
  let said: unknown;
  try {
    said = JSON.parse(message);
  } catch {
    return {};
  }
  if (typeof said !== "object" || said === null) return {};
  const { by, draft } = said as { by?: unknown; draft?: unknown };
  const where = { draft: typeof draft === "boolean" ? draft : undefined };
  if (typeof by !== "object" || by === null) return where;
  const { turn, press } = by as { turn?: unknown; press?: unknown };
  if (typeof turn === "string") return { by: { turn }, ...where };
  if (typeof press === "string") return { by: { press }, ...where };
  return where;
}
