import type { SpawnResult } from "@meridian/contracts/spawn";
import type { JsonValue } from "@meridian/contracts/threads";
import {
  type InvalidArgumentsResult,
  isInvalidArgumentsResult,
  renderInvalidArguments,
} from "../tools/invalid-arguments.js";
import { renderRefusal } from "../tools/refusal.js";
import { renderReportBlock, reportContent } from "./history-result.js";

const queuedNoReplyCopy =
  "Message queued. No reply is pushed back; the target's response is in its transcript.";
const queuedNotifyCopy = (handle: string) =>
  `Message queued. You'll be notified when ${handle} finishes.`;
const backgroundRunCopy = (handle: string) =>
  `${handle} is running in the background. You'll be notified when it finishes.`;

export function spawnToolResult(
  result: SpawnResult | InvalidArgumentsResult,
): SpawnResult | { isError: true; output: SpawnResult | InvalidArgumentsResult } {
  if ("issues" in result) return { isError: true, output: result };
  if (result.status !== "error" || result.execution !== undefined) return result;
  return { isError: true, output: result };
}

export function renderSpawnOutput(value: JsonValue): string {
  if (isInvalidArgumentsResult(value)) return renderInvalidArguments("spawn", value.issues);
  if (!isSpawnResult(value)) return renderRefusal(value);
  const result = value as SpawnResult;
  const warnings = result.warnings?.map((warning) => `Warning: ${warning}`) ?? [];
  const draft = result.draftLabel ? [`Draft: ${JSON.stringify(result.draftLabel)}`] : [];
  return [...warnings, ...draft, renderResult(result, value)].join("\n");
}

function renderResult(result: SpawnResult, value: JsonValue): string {
  if (result.status === "background") {
    if (result.execution !== undefined) return backgroundRunCopy(result.handle);
    return result.notifiesCaller ? queuedNotifyCopy(result.handle) : queuedNoReplyCopy;
  }
  const report = result.report;
  if (!report)
    return renderRefusal(result.status === "error" ? (result.error as JsonValue) : value);
  return [
    `Subagent ${report.handle}`,
    renderReportBlock({
      outcome: result.outcome ?? "failed",
      source: report.source,
      reason: result.status === "error" ? (result.reason ?? null) : null,
      partial: false,
      content: reportContent(report.summary, report.payload, report.artifacts),
    }),
  ].join("\n");
}

function isSpawnResult(value: JsonValue): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return value.status === "completed" || value.status === "error" || value.status === "background";
}
