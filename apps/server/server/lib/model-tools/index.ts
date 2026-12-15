import type { UserId } from "@meridian/contracts";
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
import { createBashTaskHandler } from "./sandbox-bash.js";
import { createSaveAgentsRegistration } from "./save-agents.js";
import type { ToolWiringDeps } from "./tool-context.js";
import { createWorkHandler } from "./work-tool.js";

export { createReferenceReader } from "./reference-reader.js";
export type { ToolWiringDeps } from "./tool-context.js";

export function createModelToolRegistrations(deps: ToolWiringDeps): ToolRegistration[] {
  const isSubscribed = deps.isSubscribed;
  const hasRealSandbox =
    deps.sandboxHost && isSubscribed
      ? (writerId: string) => isSubscribed(writerId as UserId)
      : undefined;
  return [
    ...createCoreToolRegistrations(
      deps.documentView,
      {
        read: createReadHandler(deps),
        write: createWriteHandler(deps),
        work: createWorkHandler(deps),
        comment: createCommentHandler(deps),
        ls: createLsHandler(deps),
        grep: createGrepHandler(deps),
        bash: createBashHandler(deps),
        ...(hasRealSandbox ? { bash_task: createBashTaskHandler(deps) } : {}),
      },
      hasRealSandbox ? { hasRealSandbox } : undefined,
    ),
    createSaveAgentsRegistration(deps),
    ...createSkillToolRegistrations(deps),
  ];
}
