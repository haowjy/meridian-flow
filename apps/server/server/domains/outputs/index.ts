import type { ModelCall } from "../runtime/index.js";
import type { ObjectStorePort } from "../storage/index.js";
import { createAuthorOutputs } from "./author-outputs.js";
import { createOutputComments } from "./comments.js";
import { createPlaySessions } from "./interactive/play-sessions.js";
import { createRoleplayRunner } from "./interactive/roleplay-runner.js";
import { webGameManifest } from "./interactive/web-game.js";
import { createPublicationReader, outputRss } from "./publication.js";
import type { SnapshotDependencies } from "./snapshot-builder.js";

import { createVideoBundles } from "./video-bundle.js";

export { OUTPUT_COMMENT_ANCHOR_BYTES, OUTPUT_COMMENT_BODY_BYTES } from "./comments.js";
export { playTokenPattern } from "./interactive/play-sessions.js";
export { hashOutputToken, outputNotFound } from "./publication.js";
export type { SnapshotDependencies } from "./snapshot-builder.js";

export function createOutputs(
  deps: SnapshotDependencies & {
    objects: Pick<ObjectStorePort, "copy" | "delete" | "getStream">;
    modelCall: ModelCall;
  },
) {
  const author = createAuthorOutputs(deps);
  const publication = createPublicationReader(deps.db);
  const sessions = createPlaySessions(deps.db);
  return {
    author,
    publication,
    sessions,
    gameManifest: (credential: string) => webGameManifest(publication, credential),
    roleplayTurn: createRoleplayRunner(deps.db, sessions, deps.modelCall),
    bundles: createVideoBundles(publication, author, deps.objects),
    comments: createOutputComments(deps, author, publication),
    rss: (credential: string, origin: string) => outputRss(publication, credential, origin),
  };
}

export type Outputs = ReturnType<typeof createOutputs>;
