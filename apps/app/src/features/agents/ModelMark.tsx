import type { ModelOption } from "@meridian/contracts/protocol";
import { type BrandKey, BrandMark } from "@/components/app/ClientBrandIcon";

const BRAND_BY_MAKER: Readonly<Record<string, BrandKey>> = {
  anthropic: "claude",
  openai: "openai",
  deepseek: "deepseek",
  google: "google",
  xai: "grok",
};

export function ModelMark({ maker }: { maker: ModelOption["maker"] }) {
  const brand = maker && Object.hasOwn(BRAND_BY_MAKER, maker) ? BRAND_BY_MAKER[maker] : null;
  if (!brand) {
    return <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 shrink-0" />;
  }
  return <BrandMark brand={brand} />;
}
