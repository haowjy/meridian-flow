import type { AskContinuationState, AskResolution, AskStatus } from "@meridian/contracts/threads";
import { asks } from "@meridian/database/schema";
import { type SQL, sql } from "drizzle-orm";

export function continuationOwedSql(table: SQL = sql`${asks}`): SQL {
  return sql`(${table}.continuation = 'pending'
    OR (${table}.continuation IS NULL AND ${table}.status = 'answered' AND ${table}.resolution->>'kind' = 'answers'))`;
}

export function isContinuationOwed(ask: {
  continuation: AskContinuationState | null;
  status: AskStatus;
  resolution: AskResolution | null;
}): boolean {
  return (
    ask.continuation === "pending" ||
    (ask.continuation === null && ask.status === "answered" && ask.resolution?.kind === "answers")
  );
}
