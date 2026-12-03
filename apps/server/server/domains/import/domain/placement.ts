import type { ImportArea } from "@meridian/contracts";

export interface ImportPlacement {
  destinations: {
    area: ImportArea;
    folderId: string | null;
    uri: string;
    fellBack: boolean;
  }[];
  topLevelSegments: Record<string, string>;
}
