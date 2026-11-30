import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import {
  currentDrizzleDb,
  type DrizzleDb,
  isInDrizzleTransaction,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { documentWriteKeys } from "../../../shared/write-key-owners.js";
import { writeKeysEnabled } from "../../../shared/write-keys.js";

export function createDrizzleMarkdownTransaction(db: Database) {
  return async <T>(
    label: string,
    documentIds: DocumentId | readonly DocumentId[],
    work: (tx: DrizzleDb) => Promise<T>,
  ): Promise<T> => {
    const writeKeys =
      writeKeysEnabled && !isInDrizzleTransaction()
        ? await documentWriteKeys(db, documentIds)
        : undefined;
    return runInDrizzleTransaction(db, { label, writeKeys }, () => work(currentDrizzleDb(db)));
  };
}
