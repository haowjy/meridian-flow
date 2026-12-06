#!/usr/bin/env -S node --import tsx
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

type Attempt = {
  transactionLabel: string;
  writeKeys: string[];
  queueWaitMs: number;
  postgresWaitMs: number | null;
  holdMs: number | null;
  poolConnectionsInUse?: number;
  missingKeyRerun: boolean;
  outcome: string;
  errorCode: string | null;
};

async function main(): Promise<void> {
  const groups = new Map<string, Attempt[]>();
  const paths = process.argv.slice(2);
  for (const path of paths.length ? paths : ["-"]) {
    const input = path === "-" ? process.stdin : createReadStream(path);
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line.includes('"write_keys.attempt"')) continue;
      const start = line.indexOf("{");
      const end = line.lastIndexOf("}");
      if (start < 0 || end < start) continue;
      let event: { name: string; payload?: Attempt } & Partial<Attempt>;
      try {
        event = JSON.parse(line.slice(start, end + 1));
      } catch {
        continue;
      }
      if (event.name !== "write_keys.attempt") continue;
      const attempt = event.payload ?? event;
      if (!attempt.transactionLabel || !attempt.writeKeys) continue;
      const group = `${attempt.transactionLabel} (${attempt.writeKeys.length ? "keyed" : "unkeyed"})`;
      let rows = groups.get(group);
      if (!rows) {
        rows = [];
        groups.set(group, rows);
      }
      rows.push(attempt as Attempt);
    }
  }

  if (!groups.size) {
    console.error("No write_keys.attempt events found.");
    process.exitCode = 1;
  } else {
    console.table(
      [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([transaction, rows]) => ({
          transaction,
          attempts: rows.length,
          commits: rows.filter((row) => row.outcome === "commit").length,
          "queue ms p50/p99/max": stats(rows.map((row) => row.queueWaitMs)),
          "Postgres ms p50/p99/max": stats(rows.map((row) => row.postgresWaitMs)),
          "total wait ms p50/p99/max": stats(
            rows.map((row) =>
              row.postgresWaitMs === null ? null : row.queueWaitMs + row.postgresWaitMs,
            ),
          ),
          "hold ms p50/p99/max": stats(rows.map((row) => row.holdMs)),
          "holds above 1 s": rows.filter((row) => (row.holdMs ?? 0) > 1_000).length,
          "pool in use max": rows.reduce(
            (max, row) => Math.max(max, row.poolConnectionsInUse ?? 0),
            0,
          ),
          "missing keys": rows.filter((row) => row.outcome === "missing_keys").length,
          "rerun attempts": rows.filter((row) => row.missingKeyRerun).length,
          "SQL 40P01": rows.filter((row) => row.errorCode === "40P01").length,
          "SQL 40001": rows.filter((row) => row.errorCode === "40001").length,
        })),
    );
  }
}

function stats(samples: (number | null | undefined)[]) {
  const times = samples.filter((ms): ms is number => ms != null).sort((a, b) => a - b);
  const at = (p: number) => times[Math.ceil(times.length * p) - 1]?.toFixed(2) ?? "-";
  return `${at(0.5)} / ${at(0.99)} / ${at(1)}`;
}

void main();
