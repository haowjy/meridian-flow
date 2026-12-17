import { z } from "zod";

const bundleItem = z.strictObject({
  itemKey: z.string(),
  path: z.string(),
  title: z.string(),
});
export const videoBundleManifest = z.strictObject({
  formatVersion: z.literal(1),
  output: z.strictObject({ id: z.uuid(), title: z.string(), description: z.string().nullable() }),
  snapshot: z.strictObject({
    id: z.uuid(),
    versionNumber: z.number().int(),
    createdAt: z.iso.datetime(),
  }),
  episodes: z.array(bundleItem),
  scripts: z.array(bundleItem),
  storyboards: z.array(bundleItem),
  assets: z.array(bundleItem.extend({ mime: z.string().nullable(), size: z.number().nullable() })),
  documents: z.array(bundleItem),
  mountedWorlds: z.array(
    z.strictObject({
      spaceId: z.uuid(),
      alias: z.string(),
      path: z.string(),
      title: z.string(),
      treeVersion: z.string(),
    }),
  ),
});
export type VideoBundleManifest = z.infer<typeof videoBundleManifest>;
