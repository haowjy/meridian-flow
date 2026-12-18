const optimisticallyOnboarded = new Set<string>();

export function markOptimisticallyOnboarded(userId: string): void {
  optimisticallyOnboarded.add(userId);
}

export function isOptimisticallyOnboarded(userId: string): boolean {
  return optimisticallyOnboarded.has(userId);
}
