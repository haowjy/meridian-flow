export type TelemetryPropertyValue = string | number | boolean | null;

export interface TelemetryCaptureInput {
  distinctId: string;
  event: string;
  properties: Record<string, TelemetryPropertyValue>;
  uuid?: string;
}

export interface TelemetrySink {
  capture(input: TelemetryCaptureInput): void;
  shutdown(): Promise<void>;
}
