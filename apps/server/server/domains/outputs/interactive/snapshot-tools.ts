import type { Database } from "@meridian/database";
import { spaceSnapshotItems } from "@meridian/database/schema";
import type { Tool, ToolResultPart, ToolUsePart } from "@meridian-flow/runtime/gateway";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";

const after = z.number().int().min(-1).max(2147483647).optional();
const listInput = z.strictObject({ after });
const readInput = z.strictObject({
  itemKey: z.string().max(1024),
  offset: z.number().int().min(0).max(1000000000).optional(),
});
const searchInput = z.strictObject({ query: z.string().trim().min(1).max(200), after });
const pageSize = 20;
const readSize = 4000;

export const snapshotTools: Tool[] = [
  {
    type: "function",
    name: "list_items",
    description:
      "List frozen canon documents by item key and title, in tree order. Use nextAfter to get another page.",
    inputSchema: z.toJSONSchema(listInput),
  },
  {
    type: "function",
    name: "read_item",
    description:
      "Read a frozen canon document by itemKey. Use nextOffset to continue a long document.",
    inputSchema: z.toJSONSchema(readInput),
  },
  {
    type: "function",
    name: "search_items",
    description:
      "Find frozen canon documents containing a literal case-insensitive substring in title or text. Use nextAfter for another page.",
    inputSchema: z.toJSONSchema(searchInput),
  },
];

export async function executeSnapshotTool(
  db: Database,
  snapshotId: string,
  call: ToolUsePart,
): Promise<ToolResultPart> {
  const tx = currentDrizzleDb(db);
  const { itemKey, title, orderIndex, markdown } = spaceSnapshotItems;
  const inCanon = and(
    eq(spaceSnapshotItems.snapshotId, snapshotId),
    eq(spaceSnapshotItems.kind, "document"),
  );
  const result = (value: unknown): ToolResultPart => ({
    type: "tool_result",
    toolCallId: call.toolCallId,
    content: [{ type: "text", text: JSON.stringify(value) }],
  });
  const invalid = (error: string) => ({ ...result({ error }), isError: true });

  if (call.inputParseError) return invalid("Invalid arguments");
  if (call.toolName === "read_item") {
    const parsed = readInput.safeParse(call.input);
    if (!parsed.success) return invalid("Invalid read_item arguments");
    const offset = parsed.data.offset ?? 0;
    const [row] = await tx
      .select({
        itemKey,
        title,
        text: sql<string>`substring(${markdown}, ${offset + 1}::int, ${readSize + 1}::int)`,
      })
      .from(spaceSnapshotItems)
      .where(and(inCanon, eq(itemKey, parsed.data.itemKey)));
    if (!row) return invalid("No such frozen document");
    const chars = Array.from(row.text);
    return result({
      ...row,
      text: chars.slice(0, readSize).join(""),
      nextOffset: chars.length > readSize ? offset + readSize : null,
    });
  }

  const listing = call.toolName === "list_items" ? listInput.safeParse(call.input) : undefined;
  const searching =
    call.toolName === "search_items" ? searchInput.safeParse(call.input) : undefined;
  const args = listing || searching;
  if (!args?.success) return invalid("Unknown snapshot tool or invalid arguments");
  const cursor = args.data.after ?? -1;
  const query = searching?.success ? searching.data.query : null;
  const rows = await tx
    .select({ itemKey, title, orderIndex })
    .from(spaceSnapshotItems)
    .where(
      and(
        inCanon,
        gt(orderIndex, cursor),
        query === null
          ? undefined
          : sql`(strpos(lower(${title}), lower(${query})) > 0 or strpos(lower(${markdown}), lower(${query})) > 0)`,
      ),
    )
    .orderBy(asc(orderIndex))
    .limit(pageSize + 1);
  return result({
    items: rows.slice(0, pageSize).map(({ itemKey, title }) => ({ itemKey, title })),
    nextAfter: rows.length > pageSize ? rows[pageSize - 1].orderIndex : null,
  });
}
