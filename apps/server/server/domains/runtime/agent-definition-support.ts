import type { Gateway } from "@meridian-flow/runtime/gateway";

export function agentModelUnavailableReasons(
  gateway: Pick<Gateway, "listModels">,
  model: string,
): string[] {
  if (!gateway.listModels().some((item) => item.id === model)) {
    return [`The model ${model} isn't available.`];
  }
  return [];
}
