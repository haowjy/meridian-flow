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

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;

export function canonicalPackageId(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const hasScheme = URL_SCHEME_RE.test(trimmed);
  if (!hasScheme && !trimmed.includes("/")) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) return undefined;
  const segments = parsed.pathname
    .split("/")
    .filter(Boolean)
    .map((part) => part.toLowerCase());

  if (host === "github.com" && segments.length >= 2) {
    const repo = (segments[1] as string).replace(/\.git$/, "");
    return `github.com/${segments[0]}/${repo}`;
  }
  if (host === MARKETPLACE_HOST && segments.length === 1) {
    return `${MARKETPLACE_HOST}/${segments[0]}`;
  }
  const normalizedPath = parsed.pathname
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  return `${host}${normalizedPath}`;
}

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
