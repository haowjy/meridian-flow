import { PackageFetchError } from "../../ports/package-fetcher.js";

const NAME = /^[A-Za-z0-9._-]+$/;

export type GithubSource = { owner: string; repo: string; segments: string[] };

export function parseGithubUrl(raw: string): GithubSource {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PackageFetchError("bad-url", `Not a URL: ${raw}`);
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") {
    throw new PackageFetchError("host-refused", "Only https://github.com URLs can be imported");
  }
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
  const [owner, repoPart, kind, ...segments] = parts;
  const repo = repoPart?.replace(/\.git$/, "");
  if (!owner || !repo || !NAME.test(owner) || !NAME.test(repo)) {
    throw new PackageFetchError("bad-url", "Expected https://github.com/<owner>/<repo>");
  }
  if (kind !== undefined && (kind !== "tree" || segments.length === 0)) {
    throw new PackageFetchError("bad-url", "Expected a repository, or /tree/<ref>[/<path>]");
  }
  return { owner, repo, segments };
}
