import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { discoverSpecs } from "./lib/spec-manifests.mjs";
import {
  CHANGELOG_CATEGORIES,
  CHANGELOG_HEADING,
  extractSection,
  parsePrChangelog,
} from "./pr-changelog.mjs";

const TEMPLATE_PATH = ".github/PULL_REQUEST_TEMPLATE.md";
const GH_TIMEOUT_MS = 10_000;

const PRODUCT_FILE = /^(apps|packages)\/.+\.(ts|tsx|css|mjs|js)$/;
const TEST_FILE = /\.test\.|\/test-support\/|\/__tests__\/|\/__test-support__\//;

const NO_BROWSER_CLAIM = /browser:\s*none\b/i;
const IMAGE = /!\[[^\]]*\](?:\([^)]+\)|\[[^\]]+\])|<img\s/;

const template = readFileSync(TEMPLATE_PATH, "utf8");
const headings = template
  .split("\n")
  .filter((line) => line.startsWith("## "))
  .map((line) => line.trim());

const scaffoldLines = new Set(
  template
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean),
);

function hasAuthoredLine(content) {
  return content
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((line) => line.trim())
    .some((line) => line && !scaffoldLines.has(line));
}

const bodyPath = process.argv.slice(2).find((arg) => !arg.startsWith("-"));

function currentPr() {
  const result = spawnSync("gh", ["pr", "view", "--json", "body,isDraft,state"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GH_TIMEOUT_MS,
  });

  if (result.error) {
    if (result.error.code === "ENOENT") {
      return { skip: "gh CLI is not installed" };
    }
    if (result.error.code === "ETIMEDOUT") {
      return { skip: "timed out reaching GitHub" };
    }
    return { skip: `could not run gh (${result.error.message})` };
  }

  if (result.status !== 0) {
    const stderr = (result.stderr ?? "").trim();
    if (/no pull requests found/i.test(stderr)) {
      return { skip: "no PR for this branch" };
    }
    const firstLine = stderr.split(/\r?\n/)[0] || `gh pr view exited with ${result.status}`;
    return { skip: `could not fetch PR (${firstLine})` };
  }

  try {
    const pr = JSON.parse(result.stdout);
    if (pr.state && pr.state !== "OPEN") {
      return { skip: `no open PR for this branch (latest PR is ${pr.state.toLowerCase()})` };
    }
    return { body: pr.body ?? "", isDraft: Boolean(pr.isDraft) };
  } catch {
    return { skip: "could not parse gh pr view output" };
  }
}

let body;
let isDraft = false;

if (bodyPath) {
  body = readFileSync(bodyPath, "utf8");
} else {
  const pr = currentPr();
  if ("skip" in pr) {
    console.log(`check:pr-body: skipped — ${pr.skip}.`);
    process.exit(0);
  }
  body = pr.body;
  isDraft = pr.isDraft;
}
const changedFileText = execFileSync("git", ["diff", "--name-only", "origin/main...HEAD"], {
  encoding: "utf8",
});
const changedFiles = changedFileText
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean);

const failures = [];
const changelogGuidance = `write one-line bullets starting ${CHANGELOG_CATEGORIES.map((category) => `- ${category}:`).join(", ")}`;

for (const heading of headings) {
  const content = extractSection(body, heading);
  if (heading === CHANGELOG_HEADING) {
    const parsed = parsePrChangelog(body);
    if (content === null || !hasAuthoredLine(content) || parsed.kind === "invalid") {
      const reason = parsed.kind === "invalid" ? ` (${parsed.reason})` : "";
      failures.push(
        `invalid ${CHANGELOG_HEADING}${reason}: ${changelogGuidance}; keep each entry on one ` +
          "line with at most 300 characters of text and no continuation lines, sub-bullets, or " +
          "other content; or write one line as None. <reason>",
      );
    }
  } else if (content === null) {
    failures.push(`missing section: ${heading}`);
  } else if (!hasAuthoredLine(content)) {
    failures.push(`section says nothing beyond the template scaffold: ${heading}`);
  }
}

const touchesProduct = changedFiles.some(
  (file) => PRODUCT_FILE.test(file) && !TEST_FILE.test(file),
);
if (touchesProduct && !IMAGE.test(body) && !NO_BROWSER_CLAIM.test(body)) {
  failures.push(
    "product sources changed but the body has no browser screenshot or GIF and no " +
      '"Browser: none" claim with its reason: verification is a browser run (AGENTS.md)',
  );
}

const verificationSection = extractSection(body, "## Verification") ?? "";
function approvedOnMain(manifestPath) {
  try {
    const raw = execFileSync("git", ["show", `origin/main:${manifestPath}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return JSON.parse(raw).approval?.fingerprint ?? null;
  } catch {
    return null;
  }
}
// check:specs keeps each manifest's approval equal to its code, so a changed approval is a
// diff that changed spec'd code.
for (const spec of discoverSpecs(process.cwd())) {
  if (approvedOnMain(spec.manifestPath) === spec.approval?.fingerprint) continue;
  const escaped = spec.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const specLine = new RegExp(`^[-*]?\\s*Spec\\s+\`?${escaped}\`?:\\s+\\S`, "im");
  if (!specLine.test(verificationSection)) {
    failures.push(
      `diff changes code covered by spec "${spec.name}", but ## Verification has no ` +
        `"Spec ${spec.name}: <why it still holds>" line`,
    );
  }
}

if (failures.length > 0) {
  if (isDraft) {
    console.error(`Draft PR body does not follow ${TEMPLATE_PATH} (non-blocking while draft):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(0);
  }
  console.error(`PR body does not follow ${TEMPLATE_PATH}:`);
  for (const failure of failures) console.error(`  - ${failure}`);
  console.error(
    "\nAgents: gh pr create --body-file bypasses GitHub's template " +
      "auto-fill; copy the template's sections into the body file.",
  );
  process.exit(1);
}

console.log(`PR body carries all ${headings.length} template sections.`);
