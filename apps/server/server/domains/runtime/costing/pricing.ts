import { assertValidUsage, type Usage } from "@meridian/contracts/runtime";
import type { JsonObject, PriceSource } from "@meridian/contracts/threads";

/** USD per million tokens. An unset cache rate bills at the input rate (a long write at the short one). */
export type Rates = {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
  cache_write_long?: number;
};

/** models.dev's `cost` shape: `tiers` hold absolute rates for requests with more input tokens than `size`. */
export type PriceSchedule = Rates & {
  tiers?: (Rates & { tier: { type: "context"; size: number } })[];
};

/** What the serving host charges, an estimate from list or known rates and not the provider's invoice. */
export interface ProviderCost {
  host: string;
  hostModel: string;
  schedule: PriceSchedule;
  source: string;
}

export interface ModelTokenRate {
  provider: string;
  model: string;
  writer: PriceSchedule;
  writerSource: string;
  providerCost?: ProviderCost;
}

export type ModelTokenRateLayer = "pinned" | "override" | "unmetered";

export interface ResolvedModelTokenRate extends ModelTokenRate {
  sourceLayer: ModelTokenRateLayer;
}

export interface ModelTokenRateSource {
  findRate(provider: string, model: string): ResolvedModelTokenRate | null;
}

export interface LayeredTokenRateSourceDeps {
  pinnedRates: readonly ModelTokenRate[];
  overrideRates?: readonly ModelTokenRate[];
}

export interface ComputedModelCost {
  costUsd: string;
  millicredits: string;
  priceSource: PriceSource;
  pricingSnapshot: JsonObject;
}

const ZERO_FIXTURE_SOURCE = "in-process test/mock fixture";
const USD_MICROS_PER_MILLICREDIT = 10n;

/** The charge multiplier over a writer price, as an exact fraction. Billing owns the value. */
export interface CostMargin {
  numerator: bigint;
  denominator: bigint;
}

export const MOCK_FIXTURE_TOKEN_RATES: readonly ModelTokenRate[] = [
  {
    provider: "mock",
    model: "mock-llm-v1",
    writer: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    writerSource: ZERO_FIXTURE_SOURCE,
  },
];

function rateKey(provider: string, model: string): string {
  return `${provider.toLowerCase()}::${model.toLowerCase()}`;
}

function indexRates(
  rates: readonly ModelTokenRate[],
  sourceLayer: ModelTokenRateLayer,
): Map<string, ResolvedModelTokenRate> {
  return new Map(
    rates.map((rate) => [rateKey(rate.provider, rate.model), { ...rate, sourceLayer }]),
  );
}

export function createLayeredTokenRateSource(
  deps: LayeredTokenRateSourceDeps,
): ModelTokenRateSource {
  const overrides = indexRates(deps.overrideRates ?? [], "override");
  const pinned = indexRates(deps.pinnedRates, "pinned");

  return {
    findRate(provider: string, model: string): ResolvedModelTokenRate | null {
      const key = rateKey(provider, model);
      return overrides.get(key) ?? pinned.get(key) ?? null;
    },
  };
}

function usdMicrosForTokens(tokens: number, usdPerMillionTokens: number): bigint {
  if (!Number.isInteger(tokens) || tokens < 0) {
    throw new Error(`Token count must be a non-negative integer; got ${tokens}`);
  }
  return (BigInt(tokens) * BigInt(Math.round(usdPerMillionTokens * 1_000_000))) / 1_000_000n;
}

function formatUsdFromMicros(usdMicros: bigint): string {
  const whole = usdMicros / 1_000_000n;
  const fraction = (usdMicros % 1_000_000n).toString().padStart(6, "0");
  return `${whole}.${fraction}`;
}

/** Rounds up to the next millicredit; zero stays zero. */
function meteredMillicredits(rawUsdMicros: bigint, margin: CostMargin): bigint {
  const unit = margin.denominator * USD_MICROS_PER_MILLICREDIT;
  return rawUsdMicros === 0n ? 0n : (rawUsdMicros * margin.numerator + unit - 1n) / unit;
}

function pricingSnapshotSource(rate: ResolvedModelTokenRate): string {
  return rate.sourceLayer === "override" ? `override: ${rate.writerSource}` : rate.writerSource;
}

interface UsageSplit {
  inputTokens: number;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWriteLong: number;
  output: number;
}

/** The rates a request of `inputTokens` pays: the tier it is above the size of, else the base. */
export function ratesAt(schedule: PriceSchedule, inputTokens: number): Rates {
  return (
    schedule.tiers?.reduce<Rates>(
      (active, step) => (inputTokens > step.tier.size ? step : active),
      schedule,
    ) ?? schedule
  );
}

function scheduleMicros(split: UsageSplit, schedule: PriceSchedule): bigint {
  const rates = ratesAt(schedule, split.inputTokens);
  const cacheWriteRate = rates.cache_write ?? rates.input;
  return (
    usdMicrosForTokens(split.uncachedInput, rates.input) +
    usdMicrosForTokens(split.cacheRead, rates.cache_read ?? rates.input) +
    usdMicrosForTokens(split.cacheWrite, cacheWriteRate) +
    usdMicrosForTokens(split.cacheWriteLong, rates.cache_write_long ?? cacheWriteRate) +
    usdMicrosForTokens(split.output, rates.output)
  );
}

export function estimateModelMillicredits(
  schedule: PriceSchedule,
  inputTokens: number,
  outputTokens: number,
  margin: CostMargin,
): bigint {
  let most = 0n;
  const schedules = [
    schedule,
    ...(schedule.tiers ?? []).filter((step) => inputTokens > step.tier.size),
  ];
  for (const rates of schedules) {
    const shortWrite = rates.cache_write ?? rates.input;
    const maxInputRate = Math.max(
      rates.input,
      rates.cache_read ?? rates.input,
      shortWrite,
      rates.cache_write_long ?? shortWrite,
    );
    const micros =
      usdMicrosForTokens(inputTokens, maxInputRate) +
      usdMicrosForTokens(outputTokens, rates.output);
    if (micros > most) most = micros;
  }
  return meteredMillicredits(most, margin);
}

export function extraInputMillicredits(
  schedule: PriceSchedule,
  inputTokens: number,
  useLongWrite: boolean,
  margin: CostMargin,
): bigint {
  const rates = ratesAt(schedule, inputTokens);
  const cost = (rate: number) => meteredMillicredits(usdMicrosForTokens(inputTokens, rate), margin);
  const shortWrite = rates.cache_write ?? rates.input;
  const coldRate = useLongWrite ? (rates.cache_write_long ?? shortWrite) : shortWrite;
  return cost(coldRate) - cost(rates.cache_read ?? rates.input);
}

function computeMissingUsageCost(input: { provider: string; model: string }): ComputedModelCost {
  return {
    costUsd: "0.000000",
    millicredits: "0",
    priceSource: "unknown",
    pricingSnapshot: {
      provider: input.provider,
      model: input.model,
      source: "unknown",
      sourceLayer: "unmetered",
      sourceDetail: `${input.provider}.meteringStatus.missing_usage`,
      usageMeteringStatus: "missing_usage",
      unit: "unmetered",
    },
  };
}

export function findModelTokenRate(
  provider: string,
  model: string,
  rateSource: ModelTokenRateSource,
): ResolvedModelTokenRate {
  const rate = rateSource.findRate(provider, model);
  if (!rate) {
    throw new Error(`No pinned token price for provider=${provider} model=${model}`);
  }
  return rate;
}

export type ByoAuthMode = "api_key";

export function byoModelCost(input: {
  provider: string;
  model: string;
  usage: Usage;
  authMode: ByoAuthMode;
  meteringStatus?: "missing_usage";
  rateSource: ModelTokenRateSource;
}): ComputedModelCost {
  assertValidUsage(input.usage);

  if (input.meteringStatus === "missing_usage") {
    return {
      costUsd: "0.000000",
      millicredits: "0",
      priceSource: "unknown",
      pricingSnapshot: {
        billing: "byo",
        authMode: input.authMode,
        provider: input.provider,
        model: input.model,
        estimatedListPriceUsd: "0.000000",
        source: "unknown",
        usageMeteringStatus: "missing_usage",
      },
    };
  }

  const rate = input.rateSource.findRate(input.provider, input.model);
  const providerSchedule = rate?.providerCost;
  if (!rate || !providerSchedule) {
    return {
      costUsd: "0.000000",
      millicredits: "0",
      priceSource: "unknown",
      pricingSnapshot: {
        billing: "byo",
        authMode: input.authMode,
        provider: input.provider,
        model: input.model,
        estimatedListPriceUsd: "0.000000",
        source: "unknown",
      },
    };
  }

  const cacheReadTokens = input.usage.cacheReadTokens ?? 0;
  const cacheWriteTokens = input.usage.cacheWriteTokens ?? 0;
  const cacheWriteLongTokens = input.usage.cacheWriteLongTokens ?? 0;
  const split: UsageSplit = {
    inputTokens: input.usage.inputTokens,
    uncachedInput: input.usage.inputTokens - cacheReadTokens - cacheWriteTokens,
    cacheRead: cacheReadTokens,
    cacheWrite: cacheWriteTokens - cacheWriteLongTokens,
    cacheWriteLong: cacheWriteLongTokens,
    output: input.usage.outputTokens,
  };
  const costUsd = formatUsdFromMicros(scheduleMicros(split, providerSchedule.schedule));

  return {
    costUsd,
    millicredits: "0",
    priceSource: "computed",
    pricingSnapshot: {
      billing: "byo",
      authMode: input.authMode,
      provider: rate.provider,
      model: rate.model,
      estimatedListPriceUsd: costUsd,
      source: providerSchedule.source,
    },
  };
}

export function computeModelCost(input: {
  provider: string;
  model: string;
  usage: Usage;
  meteringStatus?: "missing_usage";
  rateSource: ModelTokenRateSource;
  margin: CostMargin;
}): ComputedModelCost {
  assertValidUsage(input.usage);

  if (input.meteringStatus === "missing_usage") {
    return computeMissingUsageCost({ provider: input.provider, model: input.model });
  }

  const rate = findModelTokenRate(input.provider, input.model, input.rateSource);
  const cacheReadTokens = input.usage.cacheReadTokens ?? 0;
  const cacheWriteTokens = input.usage.cacheWriteTokens ?? 0;
  const cacheWriteLongTokens = input.usage.cacheWriteLongTokens ?? 0;
  const split = {
    inputTokens: input.usage.inputTokens,
    uncachedInput: input.usage.inputTokens - cacheReadTokens - cacheWriteTokens,
    cacheRead: cacheReadTokens,
    cacheWrite: cacheWriteTokens - cacheWriteLongTokens,
    cacheWriteLong: cacheWriteLongTokens,
    output: input.usage.outputTokens,
  };
  const writerMicros = scheduleMicros(split, rate.writer);
  const providerMicros = rate.providerCost && scheduleMicros(split, rate.providerCost.schedule);

  return {
    costUsd: formatUsdFromMicros(writerMicros),
    millicredits: meteredMillicredits(writerMicros, input.margin).toString(),
    priceSource: "computed",
    pricingSnapshot: {
      provider: rate.provider,
      model: rate.model,
      writerRates: rate.writer,
      providerCost: rate.providerCost
        ? {
            host: rate.providerCost.host,
            hostModel: rate.providerCost.hostModel,
            rates: rate.providerCost.schedule,
            costUsd: formatUsdFromMicros(providerMicros as bigint),
            source: rate.providerCost.source,
          }
        : null,
      source: pricingSnapshotSource(rate),
      sourceLayer: rate.sourceLayer,
      sourceDetail: rate.writerSource,
      unit: "usd_per_1m_tokens",
    },
  };
}
