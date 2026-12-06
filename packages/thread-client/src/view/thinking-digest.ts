import { parseToolAddress } from "@meridian/contracts/address";
import { isToolNotRunResult, isToolStoppedResult } from "@meridian/contracts/protocol";
import { isNotesStepHeldResult } from "@meridian/contracts/threads";
import type { ToolView } from "./group-delivery-segments";
import {
  documentTarget,
  type ReturnedWriteNotice,
  returnedWriteNotice,
  skillFile,
  stringInput,
  type ToolCommand,
  toolCommand,
  toolInputObject,
} from "./tool-command";
import { toolFailed } from "./tool-failed";

export type FoldToolCounts = {
  invokedSkills: Set<string>;
  readDocuments: Set<string>;
  steps: number;
  failed: number;
};

export type FoldDigest = {
  invokedSkills: string[];
  readDocuments: number;
  returnedWrite?: ReturnedWriteNotice;
  steps: number;
  failed: number;
};

export function foldDigest(tools: readonly ToolView[]): FoldDigest {
  const counts = countFoldTools(tools);
  const notice = tools.findLast((tool) => returnedWriteNotice(tool) !== undefined);
  return {
    invokedSkills: [...counts.invokedSkills],
    readDocuments: counts.readDocuments.size,
    steps: counts.steps,
    failed: counts.failed,
    ...(notice ? { returnedWrite: returnedWriteNotice(notice) } : {}),
  };
}

export function countFoldTools(tools: readonly ToolView[]): FoldToolCounts {
  const invokedSkills = new Set<string>();
  const readDocuments = new Set<string>();
  let steps = 0;
  let failed = 0;

  for (const tool of tools) {
    if (
      isNotesStepHeldResult(tool.result) ||
      isToolNotRunResult(tool.result) ||
      isToolStoppedResult(tool.result)
    ) {
      steps += 1;
      continue;
    }
    if (toolFailed(tool)) {
      failed += 1;
      continue;
    }
    const path = documentTarget(toolInputObject(tool));
    const command = toolCommand(tool);
    const skill = stringInput(toolInputObject(tool), "name");

    if (command === "skill" && skill) {
      invokedSkills.add(skill);
      continue;
    }
    if (path && isReadCommand(command) && !skillFile(path)) {
      readDocuments.add(documentIdentity(path));
      continue;
    }
    if (path && isEditCommand(command)) {
      continue;
    }
    steps += 1;
  }

  return { invokedSkills, readDocuments, steps, failed };
}

function isReadCommand(command: ToolCommand): boolean {
  return command === "read" || command === "skim";
}

function isEditCommand(command: ToolCommand): boolean {
  return (
    command === "create" ||
    command === "copy" ||
    command === "move" ||
    command === "restore" ||
    command === "delete" ||
    command === "edit" ||
    command === "undo"
  );
}

function documentIdentity(uriOrPath: string): string {
  const marker = uriOrPath.indexOf("#");
  const filePath = marker === -1 ? uriOrPath : uriOrPath.slice(0, marker);
  const parsed = parseToolAddress(filePath);
  return parsed?.normalized ?? filePath;
}
