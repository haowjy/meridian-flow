export { searchLikePatternSql, searchNormalizedSql } from "./_shared";
export * from "./agent-definition-revisions";
export * from "./agent-threads";
export * from "./billing";
export * from "./collab";
export * from "./content";
export * from "./drafts";
export * from "./imports";
export * from "./issued-slugs";
export * from "./loro";
export * from "./marketplace";
export * from "./mcp";
export * from "./model-evidence";
export * from "./package-store";
export * from "./provider-credentials";
export * from "./recent-documents";
export * from "./results";
export * from "./secrets-sealing";
export * from "./space-sharing";
export * from "./thread-asks";
export * from "./tree-nodes";
export * from "./user";
export * from "./users";

import * as agentDefinitionRevisions from "./agent-definition-revisions";
import * as agentThreads from "./agent-threads";
import * as billing from "./billing";
import * as collab from "./collab";
import * as content from "./content";
import * as documentEdits from "./document-edits";
import * as drafts from "./drafts";
import * as imports from "./imports";
import * as issuedSlugs from "./issued-slugs";
import * as loro from "./loro";
import * as marketplace from "./marketplace";
import * as mcp from "./mcp";
import * as modelEvidence from "./model-evidence";
import * as packageStore from "./package-store";
import * as providerCredentials from "./provider-credentials";
import * as recentDocuments from "./recent-documents";
import * as results from "./results";
import * as secretsSealing from "./secrets-sealing";
import * as spaceSharing from "./space-sharing";
import * as threadAsks from "./thread-asks";
import * as treeNodes from "./tree-nodes";
import * as user from "./user";
import { users } from "./users";

export const schema = {
  users,
  ...billing,
  ...content,
  ...imports,
  ...issuedSlugs,
  ...mcp,
  ...drafts,
  ...agentThreads,
  ...threadAsks,
  ...treeNodes,
  ...agentDefinitionRevisions,
  ...recentDocuments,
  ...providerCredentials,
  ...results,
  ...secretsSealing,
  ...spaceSharing,
  ...user,
  ...collab,
  ...loro,
  ...documentEdits,
  ...modelEvidence,
  ...packageStore,
  ...marketplace,
};

export * from "./document-edits";
