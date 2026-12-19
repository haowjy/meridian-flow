export { createNoopTelemetrySink } from "./adapters/noop-telemetry-sink.js";
export {
  createPostHogTelemetrySink,
  type PostHogTelemetrySinkConfig,
} from "./adapters/posthog-telemetry-sink.js";
export type {
  TelemetryCaptureInput,
  TelemetryPropertyValue,
  TelemetrySink,
} from "./ports/telemetry-sink.js";
