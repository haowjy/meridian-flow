import { PostHog } from "posthog-node";
import type { TelemetryCaptureInput, TelemetrySink } from "../ports/telemetry-sink.js";

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

export interface PostHogTelemetrySinkConfig {
  apiKey: string;
  host?: string;
  onError?: (error: unknown) => void;
}

export function createPostHogTelemetrySink(config: PostHogTelemetrySinkConfig): TelemetrySink {
  const client = new PostHog(config.apiKey, {
    host: config.host || DEFAULT_POSTHOG_HOST,
    flushAt: 20,
    flushInterval: 10_000,
  });

  client.on("error", (error) => {
    config.onError?.(error);
  });

  return {
    capture(input: TelemetryCaptureInput): void {
      try {
        client.capture({
          distinctId: input.distinctId,
          event: input.event,
          properties: input.properties,
          ...(input.uuid ? { uuid: input.uuid } : {}),
        });
      } catch (error) {
        config.onError?.(error);
      }
    },
    async shutdown(): Promise<void> {
      try {
        await client.shutdown();
      } catch (error) {
        config.onError?.(error);
      }
    },
  };
}
