import { PackageFetchError } from "../../ports/package-fetcher.js";
import { parseGithubUrl } from "./github-source.js";

export const MARKETPLACE_HOST = "packages.meridian-flow.com";
export const MARKETPLACE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type PackageSource =
  | {
      kind: "marketplace";
      host: typeof MARKETPLACE_HOST;
      slug: string;
      name: string;
      canonical: string;
    }
  | {
      kind: "github";
      host: "github.com";
      owner: string;
      repo: string;
      name: string;
      segments: string[];
      canonical: string;
    };

export const canonicalHttpsUrl = (url: string): string =>
  url.startsWith("https://") ? url : `https://${url}`;

export function parsePackageSource(raw: string): PackageSource {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PackageFetchError("bad-url", `Not a URL: ${raw}`);
  }
  if (url.protocol !== "https:") {
    throw new PackageFetchError(
      "host-refused",
      `Only https://github.com and https://${MARKETPLACE_HOST} URLs can be imported`,
    );
  }
  if (url.hostname === MARKETPLACE_HOST) {
    const parts = url.pathname
      .split("/")
      .filter(Boolean)
      .map((part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          throw new PackageFetchError("bad-url", `Malformed percent-escape in ${part}`);
        }
      });
    const [slug] = parts;
    if (parts.length !== 1 || !slug || !MARKETPLACE_SLUG.test(slug)) {
      throw new PackageFetchError("bad-url", `Expected https://${MARKETPLACE_HOST}/<slug>`);
    }
    return {
      kind: "marketplace",
      host: MARKETPLACE_HOST,
      slug,
      name: slug,
      canonical: `${MARKETPLACE_HOST}/${slug}`,
    };
  }
  if (url.hostname === "github.com") {
    const { owner, repo, segments } = parseGithubUrl(raw);
    return {
      kind: "github",
      host: "github.com",
      owner,
      repo,
      name: repo,
      segments,
      canonical: `github.com/${owner}/${repo}`.toLowerCase(),
    };
  }
  throw new PackageFetchError(
    "host-refused",
    `Only https://github.com and https://${MARKETPLACE_HOST} URLs can be imported`,
  );
}
