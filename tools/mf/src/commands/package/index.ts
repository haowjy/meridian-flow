import type { CommandGroup } from "../../core/command";
import { packageImportCommand } from "./import";
import { packageInspectCommand } from "./inspect";

export const packageGroup: CommandGroup = {
  name: "package",
  summary: "Review and import GitHub Agent and skill packages",
  commands: [packageInspectCommand, packageImportCommand],
};
