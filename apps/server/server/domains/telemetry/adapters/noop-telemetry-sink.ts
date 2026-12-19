import type { TelemetrySink } from "../ports/telemetry-sink.js";

export function createNoopTelemetrySink(): TelemetrySink {
  return {
    capture() {},
    async shutdown() {},
  };
}
