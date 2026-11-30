import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import {
  currentDrizzleDb,
  type DrizzleDb,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { documentWriteKeys } from "../../../shared/write-key-owners.js";

export function createDrizzleMarkdownTransaction(db: Database) {
  return async <T>(
    label: string,
    documentIds: DocumentId | readonly DocumentId[],
    work: (tx: DrizzleDb) => Promise<T>,
  ): Promise<T> => {
    const writeKeys = await documentWriteKeys(db, documentIds);
    return runInDrizzleTransaction(db, { label, writeKeys }, () => work(currentDrizzleDb(db)));
  };
}
