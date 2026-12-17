import type { CommandGroup } from "../../core/command";
import { marketplaceSyncCommand } from "./sync";

export const marketplaceGroup: CommandGroup = {
  name: "marketplace",
  summary: "Sync GitHub repositories into the curated marketplace",
  commands: [marketplaceSyncCommand],
};
