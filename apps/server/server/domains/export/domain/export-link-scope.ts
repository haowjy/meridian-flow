import { posix } from "node:path";
import {
  parseLinkRef,
  resolveDocumentHref,
  type SpelledHref,
  splitDocumentHrefSuffix,
} from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { documentFilenameAt, readSegment, sourcePathOf } from "@meridian/contracts/protocol";
import type { DocumentLinkScope } from "@meridian/markup";
import type { HolderLinkScope } from "@meridian/markup/links";
import { exportFilename, joinPath, sourceRootOf } from "../../context/index.js";

import { spaceExportPath } from "./export-visibility.js";

export class ExportLinkScope implements DocumentLinkScope {
  constructor(
    private readonly holderId: string,
    private readonly links: HolderLinkScope,
    private readonly paths: ReadonlyMap<string, string>,
    private readonly uris: ReadonlyMap<string, string>,
    private readonly addresses: ReadonlyMap<string, string>,
    private readonly roots: ReadonlyMap<string, string>,
    private readonly settlements: ReadonlyMap<string, string>,
    private readonly onExcluded: (address: string | null) => void,
  ) {}

  private spell(
    target: string | undefined,
    suffix: string,
    fallback: SpelledHref,
    internal: boolean,
    folder = false,
  ): SpelledHref {
    const holder = this.paths.get(this.holderId);
    if (!target || !holder) {
      if (internal) this.onExcluded(fallback.address);
      return fallback;
    }
    const path = posix
      .relative(posix.dirname(holder), target)
      .split("/")
      .map((segment) =>
        encodeURIComponent(segment).replace(
          /[!'()*]/g,
          (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
        ),
      )
      .join("/");
    return { href: (folder ? `${path || "."}/` : path) + suffix, address: fallback.address };
  }

  spellLink(attrs: { href: string; ref: string | null }): SpelledHref {
    const address = resolveDocumentHref(attrs.href, this.uris.get(this.holderId) ?? null);
    const ref = attrs.ref ? parseLinkRef(attrs.ref) : null;
    const id =
      ref?.kind === "doc"
        ? ref.documentId
        : ref?.kind === "ahead"
          ? this.settlements.get(ref.aheadId)
          : undefined;
    const resolved = ref?.kind === "folder" ? this.links.resolve(attrs, address) : null;
    const folderUri =
      resolved?.kind === "folder"
        ? resolved.folder.uri
        : !attrs.ref && address?.kind === "folder"
          ? address.uri
          : null;
    const fallback = {
      href: attrs.href,
      address:
        folderUri ??
        (id
          ? (this.uris.get(id) ??
            (address && parseToolAddress(address.uri)?.mount.kind === "home" ? address.uri : null))
          : (address?.uri ?? null)),
    };
    let target = id
      ? this.paths.get(id)
      : folderUri
        ? this.addresses.get(joinPath(folderUri, ""))
        : !attrs.ref && address
          ? this.addresses.get(address.uri)
          : undefined;
    if (ref?.kind === "ahead" && !id && address)
      target = this.addresses.get(address.uri) ?? this.aheadPath(address.uri);
    return this.spell(
      target,
      address?.suffix ?? splitDocumentHrefSuffix(attrs.href).suffix,
      fallback,
      !!attrs.ref || !!address,
      !!folderUri,
    );
  }

  spellSource(attrs: { src: string; ref: string | null }): SpelledHref {
    if (attrs.src.startsWith("asset:")) {
      const id = attrs.src.slice(6);
      const uri = this.uris.get(id);
      return this.spell(
        this.paths.get(id),
        "",
        uri ? { href: uri, address: uri } : this.links.spellSource(attrs),
        true,
      );
    }
    if (attrs.ref) return this.spellLink({ href: attrs.src, ref: attrs.ref });
    const address = resolveDocumentHref(attrs.src, this.uris.get(this.holderId) ?? "/");
    return this.spell(
      address ? this.addresses.get(address.uri) : undefined,
      address?.suffix ?? "",
      { href: attrs.src, address: address?.uri ?? null },
      !!address,
    );
  }
  private aheadPath(uri: string): string | undefined {
    const parsed = parseToolAddress(uri);
    const source = parsed && sourcePathOf(parsed);
    if (!parsed || !source?.path) return undefined;
    const path = source.path.split("/");
    path.pop();
    const filename = documentFilenameAt(parsed);
    if (!filename.ok) return undefined;
    const root = source.scheme === "space" ? "" : joinPath(sourceRootOf(parsed), "");
    if (source.scheme === "home" || (source.scheme === "space" && !spaceExportPath(source.path)))
      return undefined;
    let prefix = source.scheme === "space" ? [] : this.roots.get(root)?.split("/");
    let matched = prefix ? 0 : -1;
    for (const [address, exported] of this.addresses) {
      if (address.endsWith("/") || !address.startsWith(root)) continue;
      const folders = address.slice(root.length).split("/").slice(0, -1);
      let common = 0;
      while (common < folders.length && common < path.length && folders[common] === path[common])
        common++;
      if (common <= matched) continue;
      const parts = exported.split("/");
      prefix = parts.slice(0, parts.length - folders.length - 1 + common);
      matched = common;
    }
    if (!prefix) {
      return undefined;
    }
    const { name, extension, filetype } = filename.value;
    return [
      ...prefix,
      ...path.slice(matched).map((segment) => readSegment(segment).name),
      exportFilename(name, extension, filetype),
    ].join("/");
  }
}
