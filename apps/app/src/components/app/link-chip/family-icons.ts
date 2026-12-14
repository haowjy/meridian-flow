import { createLucideIcon, type IconNode, type LucideIcon } from "lucide-react";
import { LINK_CHIP_ICONS, type LinkChipIcon } from "@/core/editor/links";

const USER: IconNode = [
  ["path", { d: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", key: "975kel" }],
  ["circle", { cx: "12", cy: "7", r: "4", key: "17ys0d" }],
];

const NOTEBOOK_PEN: IconNode = [
  ["path", { d: "M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4", key: "re6nr2" }],
  ["path", { d: "M2 6h4", key: "aawbzj" }],
  ["path", { d: "M2 10h4", key: "l0bgd4" }],
  ["path", { d: "M2 14h4", key: "1gsvsf" }],
  ["path", { d: "M2 18h4", key: "1bu2t1" }],
  [
    "path",
    {
      d: "M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z",
      key: "pqwjuv",
    },
  ],
];

const UPLOAD: IconNode = [
  ["path", { d: "M12 3v12", key: "1x0j5s" }],
  ["path", { d: "m17 8-5-5-5 5", key: "7q97r8" }],
  ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", key: "ih7n3h" }],
];

const FILE: IconNode = [
  [
    "path",
    {
      d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z",
      key: "1oefj6",
    },
  ],
  ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5", key: "wfsgrz" }],
];

const FOLDER: IconNode = [
  [
    "path",
    {
      d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
      key: "1kt360",
    },
  ],
];

const STICKY_NOTE: IconNode = [
  [
    "path",
    {
      d: "M21 9a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z",
      key: "1dfntj",
    },
  ],
  ["path", { d: "M15 3v5a1 1 0 0 0 1 1h5", key: "6s6qgf" }],
];

const IMAGE: IconNode = [
  ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2", key: "1m3agn" }],
  ["circle", { cx: "9", cy: "9", r: "2", key: "af1f0g" }],
  ["path", { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21", key: "1xmnt7" }],
];

const FAMILY_ICON_NODES: Record<LinkChipIcon, { name: string; node: IconNode }> = {
  space: { name: "Folder", node: FOLDER },
  home: { name: "User", node: USER },
  scratch: { name: "NotebookPen", node: NOTEBOOK_PEN },
  uploads: { name: "Upload", node: UPLOAD },
  file: { name: "File", node: FILE },
  folder: { name: "Folder", node: FOLDER },
  image: { name: "Image", node: IMAGE },
  note: { name: "StickyNote", node: STICKY_NOTE },
};

const components = new Map<IconNode, LucideIcon>();

export function familyIcon(family: LinkChipIcon): LucideIcon {
  const { name, node } = FAMILY_ICON_NODES[family];
  let component = components.get(node);
  if (!component) {
    component = createLucideIcon(name, node);
    components.set(node, component);
  }
  return component;
}

export const LINK_CHIP_ICON_CSS = [
  `[data-link-chip]{--link-chip-icon:${maskImage(FILE)}}`,
  ...LINK_CHIP_ICONS.map(
    (icon) =>
      `[data-link-chip-icon="${icon}"]{--link-chip-icon:${maskImage(FAMILY_ICON_NODES[icon].node)}}`,
  ),
].join("\n");

function maskImage(node: IconNode): string {
  const shapes = node
    .map(([tag, attributes]) => {
      const drawn = Object.entries(attributes)
        .filter(([name]) => name !== "key")
        .map(([name, value]) => `${name}="${String(value)}"`)
        .join(" ");
      return `<${tag} ${drawn}/>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
