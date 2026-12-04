import { execFileSync } from "node:child_process";
import { threadSnapshotSchema } from "@meridian/contracts/protocol";

export const mf = (...args: string[]) =>
  execFileSync("./mf", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

export const snapshot = (threadId: string) =>
  threadSnapshotSchema.parse(
    JSON.parse(mf("api", "GET", `/api/threads/${threadId}/snapshot`, "--json")),
  );
