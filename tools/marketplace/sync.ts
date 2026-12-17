import { readFileSync } from "node:fs";
import path from "node:path";
import { loopbackOrigin } from "../dev/lib/dev-ports.ts";
import { runningStack } from "../dev/lib/dev-stack.ts";

type AdminPublishResult = {
  created: boolean;
  slug: string;
  version: string;
  itemsCount: number;
  warnings: string[];
};

function unwrapTransport(raw: unknown): AdminPublishResult {
  const value =
    raw && typeof raw === "object" && "__meridianTransport" in raw && "value" in raw
      ? (raw as { value: unknown }).value
      : raw;
  if (!value || typeof value !== "object") {
    throw new Error("Unexpected publish response body.");
  }
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.created !== "boolean" ||
    typeof obj.slug !== "string" ||
    typeof obj.version !== "string" ||
    typeof obj.itemsCount !== "number" ||
    !Array.isArray(obj.warnings)
  ) {
    throw new Error("Malformed publish response body.");
  }
  return {
    created: obj.created,
    slug: obj.slug,
    version: obj.version,
    itemsCount: obj.itemsCount,
    warnings: obj.warnings.map(String),
  };
}

type CuratedEntry = {
  slug: string;
  githubUrl: string;
  ref?: string;
  subpath?: string;
  title: string;
  summary: string;
  description?: string;
  category: string;
  authorName: string;
  listed?: boolean;
  sortOrder?: number;
};

const repoRoot = path.resolve(import.meta.dirname, "../..");

function resolveServerOrigin(): string {
  const fromEnv =
    process.env.MF_SERVER_URL?.trim() || process.env.MERIDIAN_API_ORIGIN?.trim() || "";
  if (fromEnv) return fromEnv;
  const stack = runningStack(repoRoot);
  if (stack) return loopbackOrigin(stack.ports.server);
  throw new Error(
    "Set MF_SERVER_URL (or MERIDIAN_API_ORIGIN), or start this checkout's stack with `pnpm dev`.",
  );
}

async function main(): Promise<void> {
  const token = process.env.FLOW_MARKETPLACE_ADMIN_TOKEN?.trim();
  if (!token) {
    throw new Error("FLOW_MARKETPLACE_ADMIN_TOKEN is required.");
  }

  const origin = resolveServerOrigin();
  const curatedPath = path.join(import.meta.dirname, "curated.json");
  const entries = JSON.parse(readFileSync(curatedPath, "utf8")) as CuratedEntry[];

  let failures = 0;
  for (const entry of entries) {
    const url = new URL("/api/agents/marketplace/admin/publish", origin);
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(entry),
    });

    const text = await response.text();
    if (!response.ok) {
      failures += 1;
      console.error(`FAIL ${entry.slug} (HTTP ${response.status}): ${text}`);
      continue;
    }

    const parsed = unwrapTransport(JSON.parse(text));
    const verb = parsed.created ? "published" : "up-to-date";
    console.log(`${verb} ${parsed.slug}@${parsed.version} (${parsed.itemsCount} items)`);
    for (const warning of parsed.warnings) {
      console.warn(`  warn: ${warning}`);
    }
  }

  if (failures > 0) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
