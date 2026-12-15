import type { DocumentCheckInput, DocumentCheckSeat } from "./types";

/**
 * Which editor owns the document check. Desktop shows at most one document
 * on screen (main in Write, the side panel in Chat), and that editor enlists;
 * kept editors and the Notepad popout never do. A seat enlisting while
 * another owns waits, and takes over when the owner releases, so the swap
 * between Write and Chat works in either mount order. Enlisting or releasing
 * a seat that doesn't own changes nothing.
 */
export class DocumentCheckSeats {
  private seats = new Set<DocumentCheckSeat>();
  owner: DocumentCheckSeat | null = null;

  constructor(private readonly onOwnerChange: () => void) {}

  enlist(update: (input: DocumentCheckInput) => void): DocumentCheckSeat {
    const seat: DocumentCheckSeat = {
      update: (input) => {
        if (this.owner === seat) update(input);
      },
      release: () => {
        if (!this.seats.delete(seat) || this.owner !== seat) return;
        this.handOver(this.seats.values().next().value ?? null);
      },
    };
    this.seats.add(seat);
    if (!this.owner) this.handOver(seat);
    return seat;
  }

  private handOver(next: DocumentCheckSeat | null): void {
    this.owner = next;
    this.onOwnerChange();
  }
}
