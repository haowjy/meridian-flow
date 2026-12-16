import { type SQL, sql } from "drizzle-orm";
import { bigint, customType, jsonb, timestamp, uuid } from "drizzle-orm/pg-core";

export const byteaColumn = customType<{ data: Buffer; driverData: string }>({
  dataType() {
    return "bytea";
  },
});

export const idColumn = <T extends string = string>() =>
  uuid("id").$type<T>().primaryKey().defaultRandom();

export const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const softDeleteAt = () => timestamp("deleted_at", { withTimezone: true });

export const jsonbDefault = (name: string) => jsonb(name).notNull().default(sql`'{}'::jsonb`);

export const millicredits = (name: string) => bigint(name, { mode: "number" });

/**
 * The one search normalization: NFKC, then each code point's simple lower case, then runs of
 * Unicode White_Space as one space. `pg_c_utf8` pins lower() and [[:space:]] to Postgres's own
 * Unicode tables rather than the host's libc. `normalizeSearchText` in the server implements
 * the same rule code point by code point; change both together.
 */
export const searchNormalizedSql = (value: SQL) =>
  sql`regexp_replace(lower(normalize(${value}, NFKC) COLLATE pg_c_utf8), '[[:space:]]+', ' ', 'g')`;

/** A `LIKE` pattern matching `query` anywhere in a column built with `searchNormalizedSql`. */
export const searchLikePatternSql = (query: string) =>
  sql`likequery(${searchNormalizedSql(sql`${query}::text`)})`;
