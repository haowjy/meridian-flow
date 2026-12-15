import { isMeridianError, type MeridianError } from "@meridian/contracts/errors";
import type { TerminalCause } from "../execution/execution-finalizer.js";

export class RequestPreparationError extends Error {
  constructor(readonly original: unknown) {
    super(
      original instanceof Error || isMeridianError(original) ? original.message : String(original),
      { cause: original },
    );
    this.name = "RequestPreparationError";
  }
}

export function asPreparationFailure(error: unknown): Error | MeridianError {
  return error instanceof Error || isMeridianError(error)
    ? error
    : new Error(String(error), { cause: error });
}

export function errorTerminal(error: MeridianError | string, reason?: string): TerminalCause {
  return {
    kind: "failed",
    reason: reason ?? (typeof error === "string" ? "runtime_error" : error.code),
    error,
  };
}

export function abortTerminal(signal?: AbortSignal): TerminalCause {
  return signal?.reason === "shutdown"
    ? {
        kind: "failed",
        reason: "shutdown",
        error: "Runtime shut down before the response completed",
      }
    : { kind: "cancelled", reason: "cancelled" };
}
