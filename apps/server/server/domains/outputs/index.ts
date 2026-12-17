import type { ObjectStorePort } from "../storage/index.js";
import { createAuthorOutputs } from "./author-outputs.js";
import { createOutputComments } from "./comments.js";
import { createPublicationReader, outputRss } from "./publication.js";
import type { SnapshotDependencies } from "./snapshot-builder.js";
import { createVideoBundles } from "./video-bundle.js";

export { OUTPUT_COMMENT_ANCHOR_BYTES, OUTPUT_COMMENT_BODY_BYTES } from "./comments.js";
export { hashOutputToken, outputNotFound } from "./publication.js";
export type { SnapshotDependencies } from "./snapshot-builder.js";

export function createOutputs(
  deps: SnapshotDependencies & {
    objects: Pick<ObjectStorePort, "copy" | "delete" | "getStream">;
  },
) {
  const author = createAuthorOutputs(deps);
  const publication = createPublicationReader(deps.db);
  return {
    author,
    publication,
    bundles: createVideoBundles(publication, author, deps.objects),
    comments: createOutputComments(deps, author, publication),
    rss: (credential: string, origin: string) => outputRss(publication, credential, origin),
  };
}

export type Outputs = ReturnType<typeof createOutputs>;
