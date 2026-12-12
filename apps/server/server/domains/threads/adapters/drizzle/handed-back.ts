import { sql } from "drizzle-orm";

export function notHandedBackSql(turnIdColumn: string) {
  const column = sql.raw(turnIdColumn);
  return sql`NOT EXISTS (
    SELECT 1 FROM thread_inbox_messages handed_back
    WHERE handed_back.id = ${column} AND handed_back.handed_back_by IS NOT NULL
  )`;
}
