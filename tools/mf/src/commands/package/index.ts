import type { CommandGroup } from "../../core/command";
import { packageImportCommand } from "./import";
import { packageInspectCommand } from "./inspect";
import { packageUndoCommand, packageUpdateCommand } from "./update";

export const packageGroup: CommandGroup = {
  name: "package",
  summary: "Review, import and update GitHub Agent and skill packages",
  commands: [packageInspectCommand, packageImportCommand, packageUpdateCommand, packageUndoCommand],
};
