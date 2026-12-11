import { Component, type ComponentProps, type ComponentType, lazy, type ReactNode } from "react";

// biome-ignore lint/suspicious/noExplicitAny: matches React.lazy's own ComponentType<any> constraint.
export type RetryableLazy<T extends ComponentType<any>> = {
  Component: ComponentType<ComponentProps<T>>;
  reset(): void;
};

/**
 * Wraps `React.lazy` so an error boundary's retry can discard React's cached
 * rejected promise and re-run the dynamic `import()`.
 */
// biome-ignore lint/suspicious/noExplicitAny: matches React.lazy's own ComponentType<any> constraint.
export function retryableLazy<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): RetryableLazy<T> {
  let Inner = lazy(load);
  return {
    Component: function RetryableLazyComponent(props: ComponentProps<T>) {
      return <Inner {...props} />;
    },
    reset() {
      Inner = lazy(load);
    },
  };
}

type LazyChunkBoundaryProps = {
  onReset?: () => void;
  fallback: (retry: () => void) => ReactNode;
  children: ReactNode;
};

type LazyChunkBoundaryState = {
  failed: boolean;
  attempt: number;
};

export class LazyChunkBoundary extends Component<LazyChunkBoundaryProps, LazyChunkBoundaryState> {
  state: LazyChunkBoundaryState = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<LazyChunkBoundaryState> {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    reportError(error);
  }

  private readonly retry = () => {
    this.props.onReset?.();
    this.setState((prev) => ({ failed: false, attempt: prev.attempt + 1 }));
  };

  render(): ReactNode {
    if (this.state.failed) return this.props.fallback(this.retry);
    return this.props.children;
  }
}
