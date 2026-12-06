#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const NX_SERVICES = [
  { name: "server", project: "@meridian/server" },
  { name: "app", project: "@meridian/app" },
  { name: "www", project: "@meridian/www" },
];

const INGRESS_PREFIX = "tools/deploy/ingress/";

// Files no service build reads. `.txt` is not here: apps/www/public ships robots.txt and llms.txt.
// The tools/ and dot directories listed are owned by no Nx project and stay out of every image.
const NON_DEPLOYED_RE =
  /(\.(md|mdc)$|(^|\/)\.context\/|^docs\/|(^|\/)(__tests__|__test-support__|test-support|e2e)\/|\.(test|spec|type-test)\.[^/]+$|\.test-support\.[^/]+$|^tools\/(qa|atlas|ci|deploy|postgres)\/|^(\.github|\.cursor|\.vscode|\.config|\.meridian|tests)\/)/i;

function parseArgs(argv) {
  const opts = {
    head: "HEAD",
    base: "",
    bases: { server: "", app: "", www: "", ingress: "" },
    all: false,
    json: false,
    githubOutput: "",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === "--head") opts.head = next();
    else if (arg === "--base") opts.base = next();
    else if (arg === "--server-base") opts.bases.server = next();
    else if (arg === "--app-base") opts.bases.app = next();
    else if (arg === "--www-base") opts.bases.www = next();
    else if (arg === "--ingress-base") opts.bases.ingress = next();
    else if (arg === "--all") opts.all = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--github-output") opts.githubOutput = next();
    else throw new Error(`Unknown argument: ${arg}`);
  }
  for (const key of Object.keys(opts.bases)) {
    if (!opts.bases[key]) opts.bases[key] = opts.base;
  }
  return opts;
}

function resolveCommit(ref) {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  try {
    return execFileSync("git", ["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function changedFilesBetween(baseFull, headFull) {
  const out = execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", baseFull, headFull],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return out.split("\0").filter(Boolean);
}

function projectRoots() {
  const graph = JSON.parse(
    execFileSync("pnpm", ["nx", "graph", "--file=stdout"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  return Object.values(graph.graph.nodes).map((node) => `${node.data.root}/`);
}

function affectedProjectsForFiles(files) {
  const output = execFileSync(
    "pnpm",
    ["nx", "show", "projects", "--affected", "--stdin", "--json"],
    {
      input: files.join("\n"),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return new Set(JSON.parse(output));
}

function planDeploy(opts) {
  const headFull = resolveCommit(opts.head);
  if (!headFull) throw new Error(`Cannot resolve --head commit: ${opts.head}`);
  const headRelease = headFull.slice(0, 12);

  if (opts.all) {
    const services = Object.fromEntries(
      ["server", "app", "ingress", "www"].map((name) => [
        name,
        { deploy: true, base: null, release: headRelease, reason: "forced (--all)" },
      ]),
    );
    return { head: headRelease, services };
  }

  // Cache git diffs and Nx affected queries per unique resolved base commit.
  const diffCache = new Map();
  const nxCache = new Map();
  let roots;

  const getDiff = (baseFull) => {
    let files = diffCache.get(baseFull);
    if (!files) {
      files = changedFilesBetween(baseFull, headFull);
      diffCache.set(baseFull, files);
    }
    return files;
  };

  const getNxResult = (baseFull) => {
    let cached = nxCache.get(baseFull);
    if (cached) return cached;
    const raw = getDiff(baseFull);
    const deployed = raw.filter((file) => !NON_DEPLOYED_RE.test(file));
    if (deployed.length === 0) {
      cached = { kind: "none", affected: new Set() };
    } else {
      // Nx attributes a file outside every project only when an input names it, but a build can
      // still read it (vite.config.ts imports tools/release/), so such a file deploys everything.
      roots ??= projectRoots();
      const unowned = deployed.find(
        (file) => file.includes("\n") || !roots.some((root) => file.startsWith(root)),
      );
      cached = unowned
        ? { kind: "unowned", affected: new Set(), file: unowned }
        : { kind: "checked", affected: affectedProjectsForFiles(deployed) };
    }
    nxCache.set(baseFull, cached);
    return cached;
  };

  const services = {};

  for (const { name, project } of NX_SERVICES) {
    const rawBase = opts.bases[name];
    const baseFull = resolveCommit(rawBase);
    if (!baseFull) {
      services[name] = {
        deploy: true,
        base: null,
        release: headRelease,
        reason: rawBase ? `unknown base (${rawBase})` : "no deployed release",
      };
      continue;
    }
    const baseRelease = baseFull.slice(0, 12);
    if (baseFull === headFull) {
      services[name] = {
        deploy: false,
        base: baseRelease,
        release: baseRelease,
        reason: "already at head",
      };
      continue;
    }
    const result = getNxResult(baseFull);
    if (result.kind === "none") {
      services[name] = {
        deploy: false,
        base: baseRelease,
        release: baseRelease,
        reason: "only non-deployed files changed",
      };
    } else if (result.kind === "unowned") {
      services[name] = {
        deploy: true,
        base: baseRelease,
        release: headRelease,
        reason: `outside every Nx project (${JSON.stringify(result.file)})`,
      };
    } else if (result.affected.has(project)) {
      services[name] = {
        deploy: true,
        base: baseRelease,
        release: headRelease,
        reason: `affected (${project})`,
      };
    } else {
      services[name] = {
        deploy: false,
        base: baseRelease,
        release: baseRelease,
        reason: "unaffected",
      };
    }
  }

  // Ingress is a Caddy config container with no Nx project; select by path.
  const ingressBaseFull = resolveCommit(opts.bases.ingress);
  if (!ingressBaseFull) {
    services.ingress = {
      deploy: true,
      base: null,
      release: headRelease,
      reason: opts.bases.ingress ? `unknown base (${opts.bases.ingress})` : "no deployed release",
    };
  } else if (ingressBaseFull === headFull) {
    const baseRelease = ingressBaseFull.slice(0, 12);
    services.ingress = {
      deploy: false,
      base: baseRelease,
      release: baseRelease,
      reason: "already at head",
    };
  } else {
    const baseRelease = ingressBaseFull.slice(0, 12);
    const changed = getDiff(ingressBaseFull).some((file) => file.startsWith(INGRESS_PREFIX));
    services.ingress = {
      deploy: changed,
      base: baseRelease,
      release: changed ? headRelease : baseRelease,
      reason: changed ? `${INGRESS_PREFIX} changed` : "unaffected",
    };
  }

  return { head: headRelease, services };
}

const opts = parseArgs(process.argv.slice(2));
const plan = planDeploy(opts);
const railwayServices = ["server", "app", "ingress"].filter((name) => plan.services[name].deploy);
const any = railwayServices.length > 0 || plan.services.www.deploy;

if (opts.githubOutput) {
  const lines = [
    `railway_services=${JSON.stringify(railwayServices)}`,
    `has_railway=${railwayServices.length > 0}`,
    `server=${plan.services.server.deploy}`,
    `app=${plan.services.app.deploy}`,
    `ingress=${plan.services.ingress.deploy}`,
    `www=${plan.services.www.deploy}`,
    `any=${any}`,
    `server_release=${plan.services.server.release}`,
    `app_release=${plan.services.app.release}`,
    `www_release=${plan.services.www.release}`,
  ];
  appendFileSync(opts.githubOutput, `${lines.join("\n")}\n`);
}

if (opts.json) {
  console.log(JSON.stringify({ ...plan, railwayServices, any }, null, 2));
} else {
  console.log(`Deploy plan for ${plan.head}:`);
  for (const name of ["server", "app", "ingress", "www"]) {
    const s = plan.services[name];
    console.log(
      `  ${name.padEnd(8)} ${s.deploy ? "DEPLOY" : "skip  "}  base=${s.base ?? "-"}  target=${s.release}  (${s.reason})`,
    );
  }
}
