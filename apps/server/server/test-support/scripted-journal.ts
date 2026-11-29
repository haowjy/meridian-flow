import type {
  EventJournalReader,
  EventJournalWriter,
  JournalEntry,
} from "../domains/threads/ports/event-journal.js";

export function scriptedJournal(): EventJournalReader &
  EventJournalWriter & {
    remove(seq: bigint): void;
  } {
  let head = 0n;
  const rows: JournalEntry[] = [];
  return {
    async appendEvent(threadId, event) {
      return this.appendEvents(threadId, [event]);
    },
    async appendEvents(threadId, events) {
      for (const payload of events) {
        const seq = ++head;
        rows.push({
          id: seq.toString(),
          threadId,
          turnId: null,
          seq,
          eventType: payload.type,
          payload,
          createdAt: new Date(0).toISOString(),
        });
      }
      return head;
    },
    async headSeq() {
      return head;
    },
    async readModelProjectionWatermark() {
      return 0n;
    },
    async readAfter(threadId, seq, limit) {
      return rows.filter((row) => row.threadId === threadId && row.seq > seq).slice(0, limit);
    },
    async lastSeqBefore(threadId, seq, types) {
      return (
        rows.findLast(
          (row) => row.threadId === threadId && row.seq < seq && types.includes(row.payload.type),
        )?.seq ?? 0n
      );
    },
    remove(seq) {
      const index = rows.findIndex((row) => row.seq === seq);
      if (index < 0) throw new Error(`No scripted row at sequence ${seq}`);
      rows.splice(index, 1);
    },
  };
}
