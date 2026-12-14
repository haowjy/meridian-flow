export function isModelUsableForWriter(
  model: { provider: string } | undefined,
  flowBackedProviders: ReadonlySet<string>,
  activeByoProviders?: ReadonlySet<string>,
): boolean {
  if (!model) return false;
  return (
    flowBackedProviders.has(model.provider) || (activeByoProviders?.has(model.provider) ?? false)
  );
}
