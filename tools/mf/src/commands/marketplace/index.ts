import type { CommandGroup } from "../../core/command";
import { marketplacePublishCommand } from "./publish";
import { marketplaceSyncCommand } from "./sync";

export const marketplaceGroup: CommandGroup = {
  name: "marketplace",
  summary: "Publish local archives or sync GitHub repos into the curated marketplace",
  commands: [marketplacePublishCommand, marketplaceSyncCommand],
};
