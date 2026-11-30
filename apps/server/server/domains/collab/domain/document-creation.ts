import type { DocumentId } from "@meridian/contracts/runtime";

export type ImmediateDocumentCreation<T> = {
  persistIdentity(): Promise<DocumentId | null>;
  initializeContent(documentId: DocumentId): Promise<T>;
};

export type BulkDocumentCreation<T> = {
  persistIdentities(): Promise<readonly DocumentId[] | null>;
  initializeContent(documentIds: readonly DocumentId[]): Promise<T>;
};

export type DocumentCreationAggregate = {
  createDocument<T>(
    input: ImmediateDocumentCreation<T>,
  ): Promise<{ created: true; value: T } | { created: false }>;
  createDocuments<T>(
    input: BulkDocumentCreation<T>,
  ): Promise<{ created: true; value: T } | { created: false }>;
};

export function createDocumentCreationAggregate(input: {
  assertTransaction?(): void;
  /**
   * Arrival hook (contract §9.3), once identity and content exist. The
   * command already holds the documents' namespace key. A draft's create is no arrival:
   * it never comes through here.
   */
  onArrivals?(documentIds: readonly DocumentId[]): Promise<unknown>;
}): DocumentCreationAggregate {
  const createDocuments: DocumentCreationAggregate["createDocuments"] = async (creation) => {
    input.assertTransaction?.();
    const documentIds = await creation.persistIdentities();
    if (documentIds === null) return { created: false } as const;
    const value = await creation.initializeContent(documentIds);
    if (documentIds.length > 0) await input.onArrivals?.(documentIds);
    return { created: true, value } as const;
  };

  return {
    createDocuments,
    createDocument: (creation) =>
      createDocuments({
        persistIdentities: async () => {
          const documentId = await creation.persistIdentity();
          return documentId === null ? null : [documentId];
        },
        initializeContent: ([documentId]) => creation.initializeContent(documentId as DocumentId),
      }),
  };
}
