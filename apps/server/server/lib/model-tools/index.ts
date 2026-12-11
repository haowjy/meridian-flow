import {
  createCoreToolRegistrations,
  createSkillToolRegistrations,
  type ToolRegistration,
} from "../../domains/runtime/index.js";
import { createCommentHandler } from "./comment-tool.js";
import { createReadHandler, createWriteHandler } from "./document-tools.js";
import { createGrepHandler } from "./grep-handler.js";
import { createLsHandler } from "./listing-tools.js";
import { createBashHandler } from "./mini-bash.js";
import { createSaveAgentsRegistration } from "./save-agents.js";
import { createStandingHandler } from "./standing-tool.js";
import type { ToolWiringDeps } from "./tool-context.js";
import { createWorkHandler } from "./work-tool.js";

export { createReferenceReader } from "./reference-reader.js";
export type { ToolWiringDeps } from "./tool-context.js";

export function createModelToolRegistrations(deps: ToolWiringDeps): ToolRegistration[] {
  return [
    ...createCoreToolRegistrations(deps.documentView, {
      standing: createStandingHandler(deps),
      read: createReadHandler(deps),
      write: createWriteHandler(deps),
      work: createWorkHandler(deps),
      comment: createCommentHandler(deps),
      ls: createLsHandler(deps),
      grep: createGrepHandler(deps),
      bash: createBashHandler(deps),
    }),
    createSaveAgentsRegistration(deps),
    ...createSkillToolRegistrations(deps),
  ];
}
