export interface ContextImportDestinationLookup {
  findFolder(segments: readonly string[]): Promise<{ folderId: string } | null>;
}
