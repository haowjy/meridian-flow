import {
  apiThreadSnapshotPath,
  apiThreadTranscriptPath,
  type TranscriptPageResponse,
  threadSnapshotSchema,
} from "@meridian/contracts/protocol";
import {
  type CommandSpec,
  flag,
  intOption,
  requirePositional,
  stringOption,
} from "../../core/command";
import { jsonResponse, unknownJsonResponse } from "../../core/session";
import { blockTimings, renderBlocks } from "./block-timing";
import { chatSnapshot, projectChatView, renderChatView, selectRows } from "./chat-view";
import { resolveThreadId, THREAD_TARGET_OPTIONS } from "./resolve";

export const threadViewCommand: CommandSpec = {
  path: ["thread", "view"],
  summary:
    "Chat transcript as the app draws it: rows, replies' items, status, usage, and the failure cards the durable facts give (the latest failed reply, usage; ./mf holds no local command state, so a lost Retry or an unsent message never appears)",
  args: "<thread>",
  route: "GET /api/threads/:threadId/snapshot",
  options: {
    ...THREAD_TARGET_OPTIONS,
    turn: { type: "string", description: "Only this row's turn (id or id prefix)" },
    last: { type: "string", description: "Show the last N rows (default 20)" },
    full: {
      type: "boolean",
      description:
        "No truncation, all rows. With --json it is the inspectable form: tool input/result/output/metadata and Work receipts, raw card content (a card prints only its kind; the app words a card's title and outcome itself), report payloads, handoff seed metadata, delivery bodies, writer occurrences. Text mode summarizes and omits them",
    },
    blocks: {
      type: "boolean",
      description:
        "Per-block timing instead: sequence, type, tool, created time, gap, size. Times only the selected rows' turns (hidden plumbing and delivery turns are not timed)",
    },
  },
  examples: [
    "./mf thread view c3   # ref in the default project",
    "./mf thread view p7 --project <projectId>",
    "./mf thread view 3f9a1c   # unique id prefix",
    "./mf thread view <id> --turn <turnId> --full",
    "./mf thread view <id> --json --fields rows",
    "./mf thread view <id> --blocks --json | jq -c '.blocks[] | select(.gapMs > 5000)'",
  ],
  async run(ctx) {
    const session = await ctx.session();
    const threadId = await resolveThreadId(
      session,
      requirePositional(ctx, 0, "<thread>"),
      stringOption(ctx, "project"),
    );
    const selection = {
      full: flag(ctx, "full"),
      turnId: stringOption(ctx, "turn"),
      last: intOption(ctx, "last", 20),
    };
    const snapshot = await session.request("GET", apiThreadSnapshotPath(threadId), undefined, {
      decode: jsonResponse(threadSnapshotSchema),
    });
    let turns = snapshot.turns;
    let cursor = snapshot.hasOlderTurns ? (snapshot.olderCursor ?? null) : null;
    while (cursor) {
      if (
        !selection.full &&
        (selection.turnId
          ? turns.some(
              (turn) =>
                turn.id === selection.turnId || turn.id.startsWith(selection.turnId as string),
            )
          : chatSnapshot(snapshot, turns).view.rows.length >= selection.last)
      ) {
        break;
      }
      const page = (await session.request(
        "GET",
        apiThreadTranscriptPath(threadId, {
          order: "newest_first",
          unit: "turn",
          range: "effective",
          crossSegments: true,
          limit: 200,
          cursor,
        }),
        undefined,
        { decode: unknownJsonResponse },
      )) as TranscriptPageResponse;
      const localEntries = page.entries
        .filter((entry) => entry.ownerThreadId === threadId)
        .map((entry) => ({ ...entry.turn, blocks: entry.blocks }));
      if (localEntries.length === 0) break;
      turns = [...localEntries, ...turns];
      cursor = page.hasMore ? (page.nextCursor ?? null) : null;
    }
    const shown = chatSnapshot(snapshot, turns);
    const { view } = shown;
    if (flag(ctx, "blocks")) {
      const { rows } = selectRows(view.rows, selection);
      ctx.out.result(
        blockTimings(
          threadId,
          rows.map((row) => row.turn),
        ),
        renderBlocks,
      );
    } else {
      ctx.out.result(projectChatView(snapshot, shown, selection), renderChatView);
    }
    return undefined;
  },
};
