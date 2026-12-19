import { Component, type ComponentProps, type ComponentType, lazy, type ReactNode } from "react";
import { captureBrowserException } from "@/core/sentry";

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

type SurfaceErrorBoundaryProps = {
  onReset?: () => void;
  fallback: (retry: () => void) => ReactNode;
  children: ReactNode;
};

type SurfaceErrorBoundaryState = { failed: boolean };

/**
 * Contains both lazy chunk load failures and render crashes inside the surface
 * the writer opened, instead of replacing the whole route with an error screen.
 */
export class SurfaceErrorBoundary extends Component<
  SurfaceErrorBoundaryProps,
  SurfaceErrorBoundaryState
> {
  state: SurfaceErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): SurfaceErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    reportError(error);
    captureBrowserException(error);
  }

  componentWillUnmount(): void {
    if (this.state.failed) this.props.onReset?.();
  }

  private readonly retry = () => {
    this.props.onReset?.();
    this.setState({ failed: false });
  };

  render(): ReactNode {
    if (this.state.failed) return this.props.fallback(this.retry);
    return this.props.children;
  }
}
