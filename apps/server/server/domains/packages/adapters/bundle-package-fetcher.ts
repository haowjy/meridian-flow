import { createReadStream, existsSync } from "node:fs";
import { resolve } from "node:path";
import pins from "../builtin/pack/pins.json" with { type: "json" };
import { parseGithubUrl } from "../domain/import/github-source.js";
import {
  type FetchRequest,
  PackageFetchError,
  type PackageFetcher,
} from "../ports/package-fetcher.js";
import { normalizeSegments, readPackageArchive } from "./package-archive.js";

const packages = [pins.root, ...pins.dependencies];

export const writingPackSource = {
  url: `https://github.com/${pins.root.repo}/tree/${pins.root.tag}`,
  pin: { commit: pins.root.commit, ref: pins.root.tag, path: "" },
} satisfies FetchRequest;

export function createBundlePackageFetcher(): PackageFetcher {
  function pinFor(url: string) {
    const { owner, repo, segments } = parseGithubUrl(url);
    const pin = packages.find((pin) => pin.repo === `${owner}/${repo}`);
    if (!pin)
      throw new PackageFetchError("not-found", `${owner}/${repo} isn't in the writing pack`);
    return { pin, segments };
  }

  function commitOf(pin: (typeof packages)[number], ref: string) {
    if (ref === pin.tag || ref === pin.commit) return pin.commit;
    throw new PackageFetchError("ref-not-found", `${pin.repo}@${ref} isn't in the writing pack`);
  }

  return {
    async listTags(url, budget) {
      budget.checkTime();
      const { pin } = pinFor(url);
      return [{ tag: pin.tag, commit: pin.commit }];
    },

    async resolveRef(url, ref, budget) {
      budget.checkTime();
      return commitOf(pinFor(url).pin, ref);
    },

    async fetchTree({ url, pin: requested }, budget) {
      const { pin, segments } = pinFor(url);
      const ref = requested ? requested.ref : (segments[0] ?? null);
      const commit = commitOf(pin, requested?.commit ?? ref ?? pin.tag);
      const path = normalizeSegments(
        requested?.path ?? segments.slice(1).join("/"),
        "The URL path",
      );
      const image = resolve("builtin/pack", pin.archive);
      // Docker copies the archive under /app; Nitro's local CLI runs from apps/server.
      const local = resolve("server/domains/packages/builtin/pack", pin.archive);
      const archive =
        [image, local].find(existsSync) ??
        new URL(`../builtin/pack/${pin.archive}`, import.meta.url);
      const { files, dropped } = await readPackageArchive(createReadStream(archive), path, budget);
      if (!files.size && !dropped.length && path.length)
        throw new PackageFetchError("path-not-found", `${path.join("/")} isn't in ${pin.repo}`);
      return {
        repo: pin.repo,
        commit,
        ref,
        path: path.join("/"),
        files: Object.fromEntries(files),
        dropped,
      };
    },
  };
}
