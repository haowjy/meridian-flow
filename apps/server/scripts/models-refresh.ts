import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BILLING_MARGIN } from "../server/domains/billing/domain/billing-config.js";
import { type PriceSchedule, ratesAt } from "../server/domains/runtime/costing/pricing.js";
import { CATALOG_MODELS, FAMILIES, familyAdmits } from "../server/lib/gateway/model-catalog.js";
import { factsOf, PROVIDERS, snapshotKey } from "../server/lib/gateway/model-data.js";
import {
  compileModelRegistry,
  type ModelRegistry,
  type ModelsSnapshot,
  modelDataGaps,
  type SnapshotModel,
  unservableReason,
} from "../server/lib/gateway/registry-build.js";

const SNAPSHOT_PATH = fileURLToPath(
  new URL("../server/lib/gateway/models-snapshot.json", import.meta.url),
);
const RECHECK_AFTER_DAYS = 90;
const MARGIN = Number(BILLING_MARGIN.numerator) / Number(BILLING_MARGIN.denominator);

const { values: args } = parseArgs({
  options: {
    api: { type: "string", default: "https://models.dev/api.json" },
    "dry-run": { type: "boolean", default: false },
  },
});

interface CatalogModel extends SnapshotModel {
  status?: string;
}
type Catalog = Record<string, { models?: Record<string, CatalogModel> }>;

async function loadCatalog(source: string): Promise<Catalog> {
  if (!/^https?:\/\//.test(source)) return JSON.parse(readFileSync(source, "utf8"));
  const response = await fetch(source);
  if (!response.ok) throw new Error(`models.dev answered ${response.status}`);
  return (await response.json()) as Catalog;
}

function pick(model: CatalogModel): SnapshotModel {
  const { cost } = model;
  return {
    name: model.name,
    release_date: model.release_date,
    tool_call: model.tool_call,
    ...(model.limit ? { limit: { context: model.limit.context, output: model.limit.output } } : {}),
    ...(model.modalities ? { modalities: { input: model.modalities.input } } : {}),
    reasoning_options: model.reasoning_options ?? [],
    ...(cost
      ? {
          cost: {
            input: cost.input,
            output: cost.output,
            cache_read: cost.cache_read,
            cache_write: cost.cache_write,
            tiers: cost.tiers,
          },
        }
      : {}),
  };
}

/** The rows Flow keeps: each admitted model's maker row and route host row. */
function neededRows(catalog: Catalog): {
  providers: ModelsSnapshot["providers"];
  missing: string[];
} {
  const wanted = new Map<string, Set<string>>();
  const want = (key: string, id: string) => wanted.set(key, (wanted.get(key) ?? new Set()).add(id));
  for (const [id, entry] of Object.entries(CATALOG_MODELS)) {
    const family = FAMILIES.find((candidate) => candidate.id === entry.family);
    if (family) want(family.maker, id);
    const host = PROVIDERS.find((row) => row.id === entry.route?.host);
    if (host && entry.route) want(snapshotKey(host), entry.route.model);
  }
  const missing: string[] = [];
  const providers = Object.fromEntries(
    [...wanted.keys()].sort().map((key) => {
      const rows = [...(wanted.get(key) ?? [])].sort().flatMap((id) => {
        const row = catalog[key]?.models?.[id];
        if (!row) missing.push(`- \`${key}/${id}\`: models.dev no longer lists it.`);
        return row ? [[id, pick(row)] as const] : [];
      });
      return [key, Object.fromEntries(rows)];
    }),
  );
  return { providers, missing };
}

/** Family matches models.dev lists that the catalog does not admit yet. */
function candidateLines(catalog: Catalog): string[] {
  return FAMILIES.flatMap((family) =>
    Object.entries(catalog[family.maker]?.models ?? {})
      .filter(([id, row]) => row.status !== "deprecated" && familyAdmits(family, id))
      .filter(([id]) => !(id in CATALOG_MODELS))
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, row]) => {
        const problem = unservableReason(row);
        const price = `$${row.cost?.input ?? "?"} in / $${row.cost?.output ?? "?"} out per 1M tokens`;
        const note = problem
          ? `. Flow can't serve it (${problem}); add an exclude to the family`
          : "";
        return `- \`${family.maker}/${id}\` (family \`${family.id}\`, released ${row.release_date ?? "?"}): ${price}${note}`;
      }),
  );
}

type Fields = Map<string, string>;

function rowFields(row: SnapshotModel): Fields {
  const fields: Fields = new Map();
  const add = (path: string, value: unknown) => {
    if (value === undefined) return;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, inner] of Object.entries(value)) add(`${path}.${key}`, inner);
    } else {
      fields.set(path, Array.isArray(value) ? JSON.stringify(value) : String(value));
    }
  };
  add("row", row);
  return fields;
}

function changeLines(before: Fields, after: Fields, test: (path: string) => boolean): string[] {
  const paths = [...new Set([...before.keys(), ...after.keys()])].filter(test).sort();
  return paths.flatMap((path) => {
    const [was, now] = [before.get(path), after.get(path)];
    return was === now
      ? []
      : [`${path.replace(/^row\./, "")}: ${was ?? "none"} → ${now ?? "none"}`];
  });
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [`## ${title}`, "", ...lines, ""];
}

function notFromModelsDev(today: string): string[] {
  const lines: string[] = [];
  const todayMs = Date.parse(today);
  const add = (
    target: string,
    label: string,
    evidence: { source: string; checked: string; note?: string },
  ) => {
    const { source, checked, note } = evidence;
    const age = Math.floor((todayMs - Date.parse(checked)) / 86_400_000);
    const flag = age > RECHECK_AFTER_DAYS ? " **re-check**: open the source before merging" : "";
    lines.push(
      `- \`${target}\` ${label}: ${source}, checked ${checked} (${age} days ago)${flag}${note ? `. ${note}` : ""}`,
    );
  };
  for (const row of PROVIDERS) {
    if (row.imageLinks) {
      add(row.id, `imageLinks ${JSON.stringify(row.imageLinks.value)}`, row.imageLinks);
    }
    for (const [model, { promptHints, ...facts }] of Object.entries(row.models)) {
      for (const [name, fact] of Object.entries(facts)) {
        add(`${row.id}/${model}`, `${name} ${JSON.stringify(fact.value)}`, fact);
      }
      for (const [name, provenance] of Object.entries(promptHints ?? {})) {
        add(`${row.id}/${model}`, `promptHints.${name}`, provenance);
      }
    }
  }
  return lines;
}

type CostField = "input" | "output" | "cache_read" | "cache_write";
const COST_FIELDS: readonly CostField[] = ["input", "output", "cache_read", "cache_write"];

function overrideLines(before: ModelsSnapshot, after: ModelsSnapshot): string[] {
  return PROVIDERS.flatMap((row) =>
    Object.keys(after.providers[snapshotKey(row)] ?? {}).flatMap((id) => {
      const override = factsOf(row, id).price;
      const [was, now] = [
        before.providers[snapshotKey(row)]?.[id],
        after.providers[snapshotKey(row)]?.[id],
      ];
      if (!override || !now) return [];
      const fields = COST_FIELDS.filter((field) => override.value[field] !== undefined);
      const parts = fields.map((field) => {
        const moved =
          was?.cost && was.cost[field] !== now.cost?.[field] ? ` (was ${was.cost[field]})` : "";
        return `${field}: models.dev $${now.cost?.[field]}${moved}, billed $${override.value[field]}`;
      });
      const agrees = fields.every((field) => now.cost?.[field] === override.value[field]);
      return [
        `- \`${row.id}/${id}\` ${parts.join("; ")}. Override per ${override.source}, checked ${override.checked}.${agrees ? " **models.dev now agrees: delete the override.**" : ""}`,
      ];
    }),
  );
}

function droppedCacheRates(before: ModelsSnapshot, after: ModelsSnapshot): string[] {
  return Object.entries(after.providers).flatMap(([key, models]) =>
    Object.entries(models).flatMap(([id, model]) => {
      const old = before.providers[key]?.[id];
      return (["cache_read", "cache_write"] as const)
        .filter((field) => old?.cost?.[field] !== undefined && model.cost?.[field] === undefined)
        .map(
          (field) =>
            `- \`${key}/${id}\`: models.dev dropped \`${field}\` (was $${old?.cost?.[field]}). The provider cost estimate falls back to the input rate.`,
        );
    }),
  );
}

const RATE_CLASSES = ["input", "output", "cache_read", "cache_write", "cache_write_long"] as const;

const dollars = (value: number) => `$${Math.round(value * 1e6) / 1e6}`;

function effective(rates: ReturnType<typeof ratesAt>, rate: (typeof RATE_CLASSES)[number]) {
  if (rate === "cache_write_long")
    return rates.cache_write_long ?? rates.cache_write ?? rates.input;
  if (rate === "cache_write" || rate === "cache_read") return rates[rate] ?? rates.input;
  return rates[rate];
}

function breakpoints(...schedules: PriceSchedule[]): number[] {
  const sizes = schedules.flatMap((schedule) =>
    (schedule.tiers ?? []).map((step) => step.tier.size),
  );
  return [1, ...[...new Set(sizes)].sort((a, b) => a - b).map((size) => size + 1)];
}

interface MarginLine {
  text: string;
  negative: boolean;
}

/** Writer price × margin against the provider cost, at every breakpoint of both schedules. */
function marginLines(registry: ModelRegistry): MarginLine[] {
  return registry.providers.flatMap((provider) =>
    provider.offerings.flatMap(({ model, writerPrice, providerCost }) =>
      breakpoints(writerPrice, providerCost.schedule).map((inputTokens) => {
        const [writer, host] = [
          ratesAt(writerPrice, inputTokens),
          ratesAt(providerCost.schedule, inputTokens),
        ];
        const parts = RATE_CLASSES.flatMap((rate) => {
          if (writer[rate] === undefined && host[rate] === undefined) return [];
          const [charged, cost] = [effective(writer, rate) * MARGIN, effective(host, rate)];
          const margin =
            cost === 0 ? "free for the host" : `${((charged / cost - 1) * 100).toFixed(1)}%`;
          return [
            {
              negative: charged < cost - 1e-9,
              text: `${rate} ${dollars(charged)} vs ${dollars(cost)} (${margin})`,
            },
          ];
        });
        const where = inputTokens === 1 ? "" : ` above ${inputTokens - 1} input tokens`;
        const head = `- \`${model.id}\` on \`${provider.id}\`${where}: `;
        return {
          text: head + parts.map((part) => part.text).join("; "),
          negative: parts.some((part) => part.negative),
        };
      }),
    ),
  );
}

function buildReport(input: {
  dryRun: boolean;
  before: ModelsSnapshot;
  after: ModelsSnapshot;
  registry: ModelRegistry | undefined;
  today: string;
  candidates: readonly string[];
  missing: readonly string[];
  buildError: string | undefined;
  dataGaps: readonly string[];
  changed: boolean;
}): string {
  const { before, after, registry, today, candidates, missing, buildError, dataGaps, changed } =
    input;
  const isPrice = (path: string) => path.startsWith("row.cost.");
  const prices: string[] = [];
  const facts: string[] = [];
  const added: string[] = [];
  for (const [key, models] of Object.entries(after.providers)) {
    for (const [id, row] of Object.entries(models)) {
      const old = before.providers[key]?.[id];
      if (!old) {
        added.push(`- \`${key}/${id}\``);
        continue;
      }
      const [was, now] = [rowFields(old), rowFields(row)];
      prices.push(...changeLines(was, now, isPrice).map((line) => `- \`${key}/${id}\` ${line}`));
      facts.push(
        ...changeLines(was, now, (path) => !isPrice(path)).map(
          (line) => `- \`${key}/${id}\` ${line}`,
        ),
      );
    }
  }
  const dropped = Object.entries(before.providers).flatMap(([key, models]) =>
    Object.keys(models)
      .filter((id) => !after.providers[key]?.[id])
      .map((id) => `- \`${key}/${id}\``),
  );

  const margins = registry ? marginLines(registry) : [];
  const derived =
    registry?.providers.flatMap((provider) =>
      provider.offerings.flatMap(({ model, providerCost }) => {
        const multiplier = factsOf(
          PROVIDERS.find((row) => row.id === provider.id) ?? PROVIDERS[0],
          providerCost.hostModel,
        ).longCacheWrite?.value.multiplier;
        return multiplier === undefined
          ? []
          : [
              `- \`${provider.id}/${model.id}\`: $${providerCost.schedule.input} input × ${multiplier} = $${providerCost.schedule.cache_write_long} per 1M long-TTL cache-write tokens`,
            ];
      }),
    ) ?? [];

  const problems = missing.length > 0 || buildError || dataGaps.length > 0;
  const header = changed
    ? [
        `models.dev changed since the snapshot of ${before.takenAt}.`,
        "",
        "Flow charges writer prices from `model-catalog.json`, so nothing here changes a charge.",
        input.dryRun
          ? "Nothing was written (`--dry-run`); run `pnpm models:refresh` on a branch to apply it."
          : "The snapshot was rewritten: review the diff to `apps/server/server/lib/gateway/models-snapshot.json` and open a PR.",
        ...(problems
          ? ["", "`pnpm models:refresh` refuses to write until the problems below are fixed."]
          : []),
        "",
      ]
    : [`No changes since the snapshot of ${before.takenAt}.`, ""];
  return [
    ...header,
    ...section("Admitted models models.dev no longer lists", missing),
    ...section("model-data.json that does not fit the snapshot", dataGaps),
    ...section("The new snapshot would not build", buildError ? [buildError] : []),
    ...section("Candidates without a models entry", candidates),
    ...section("New rows", added),
    ...section("Removed rows", dropped),
    ...section("Provider price changes", prices),
    ...section("Dropped cache rates", droppedCacheRates(before, after)),
    ...section("Limit, modality, reasoning and cache changes", facts),
    ...section(
      "Negative margins (writer × margin below provider cost)",
      margins.filter((line) => line.negative).map((line) => line.text),
    ),
    ...section(
      `Writer price × ${MARGIN} against provider cost`,
      margins.map((line) => line.text),
    ),
    ...section("Prices Flow charges that differ from models.dev's", overrideLines(before, after)),
    ...section("Derived long-TTL cache-write prices", derived),
    ...section("Not from models.dev", [
      `Held in \`model-data.json\`. A date older than ${RECHECK_AFTER_DAYS} days means someone should open the source and confirm it still holds.`,
      "",
      ...notFromModelsDev(today),
    ]),
  ].join("\n");
}

const dryRun = args["dry-run"];
const before = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")) as ModelsSnapshot;
const today = new Date().toISOString().slice(0, 10);
const catalog = await loadCatalog(args.api as string);
const { providers, missing } = neededRows(catalog);
if (missing.length > 0 && !dryRun) throw new Error(`Nothing written.\n${missing.join("\n")}`);
const snapshotChanged = JSON.stringify(providers) !== JSON.stringify(before.providers);
const after: ModelsSnapshot = { takenAt: snapshotChanged ? today : before.takenAt, providers };

let registry: ModelRegistry | undefined;
let buildError: string | undefined;
const dataGaps = modelDataGaps(after);
if (!dryRun && dataGaps.length > 0) throw new Error(`Nothing written.\n${dataGaps.join("\n")}`);
try {
  registry = compileModelRegistry(after);
} catch (error) {
  if (!dryRun) throw error;
  buildError = (error as Error).message;
}
const changed =
  snapshotChanged || missing.length > 0 || buildError !== undefined || dataGaps.length > 0;
const report = buildReport({
  before,
  after,
  registry,
  today,
  candidates: candidateLines(catalog),
  missing,
  buildError,
  dataGaps,
  changed,
  dryRun,
});

if (snapshotChanged && !dryRun) {
  writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(after, null, 2)}\n`);
}
console.log(report);
