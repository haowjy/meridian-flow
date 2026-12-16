import type { TurnId } from "@meridian/contracts/runtime";
import { isTerminalTurnStatus } from "@meridian/contracts/threads";
import {
  isHistoryEntryTurn,
  isInformationalSystemTurn,
  type LineageTurnHeader,
} from "../../threads/index.js";

export interface HistoryEntryHeader {
  ordinal: number;
  kind: "user" | "assistant" | "system" | "compaction";
  role: "user" | "assistant" | "system";
  turnIds: TurnId[];
  head: LineageTurnHeader;
  tail: LineageTurnHeader;
  settled: boolean;
}

export type HistoryWindowMode =
  | { kind: "tail"; limit: number }
  | { kind: "from"; from: number; before?: number; limit: number }
  | { kind: "before"; before: number; limit: number }
  | { kind: "around"; around: number; limit: number };

export function buildHistoryEntries(headers: readonly LineageTurnHeader[]): HistoryEntryHeader[] {
  const entries: HistoryEntryHeader[] = [];
  let leadingInfo: TurnId[] = [];

  for (const header of headers) {
    if (!isHistoryEntryTurn(header)) {
      if (isInformationalSystemTurn(header)) {
        const prev = entries.at(-1);
        if (prev) {
          prev.turnIds.push(header.id as TurnId);
        } else {
          leadingInfo.push(header.id as TurnId);
        }
      }
      continue;
    }

    if (header.role === "compaction") {
      const leading = leadingInfo;
      if (leading.length > 0) leadingInfo = [];
      entries.push({
        ordinal: entries.length + 1,
        kind: "compaction",
        role: "system",
        turnIds: [...leading, header.id as TurnId],
        head: header,
        tail: header,
        settled: true,
      });
      continue;
    }

    const prev = entries.at(-1);
    if (header.role === "assistant" && prev?.kind === "assistant") {
      prev.turnIds.push(header.id as TurnId);
      prev.tail = header;
      prev.settled = prev.settled && isTerminalTurnStatus(header.status);
      continue;
    }

    const kind =
      header.role === "assistant" ? "assistant" : header.role === "user" ? "user" : "system";
    const leading = leadingInfo;
    if (leading.length > 0) leadingInfo = [];
    entries.push({
      ordinal: entries.length + 1,
      kind,
      role: kind,
      turnIds: [...leading, header.id as TurnId],
      head: header,
      tail: header,
      settled: isTerminalTurnStatus(header.status),
    });
  }

  return entries;
}

export function parseWindowMode(
  input: { around?: number; from?: number; before?: number; limit?: number },
  defaultLimit: number,
): HistoryWindowMode {
  const limit = input.limit ?? defaultLimit;
  if (input.around !== undefined) return { kind: "around", around: input.around, limit };
  if (input.from !== undefined)
    return { kind: "from", from: input.from, before: input.before, limit };
  if (input.before !== undefined) return { kind: "before", before: input.before, limit };
  return { kind: "tail", limit };
}

export function clampNote(requested: number, totalTurns: number, single = false): string {
  return `requested turn ${requested} > ${totalTurns}; showing ${single ? `turn ${totalTurns}` : "last turns"}`;
}

export interface SelectedHistoryWindow {
  entries: HistoryEntryHeader[];
  clamped: boolean;
  hasEarlier: boolean;
  hasLater: boolean;
  firstLaterOrdinal?: number;
}

export function selectHistoryWindow(
  allEntries: readonly HistoryEntryHeader[],
  mode: HistoryWindowMode,
  options?: { userOnly?: boolean },
): SelectedHistoryWindow {
  const totalTurns = allEntries.length;
  const filtered = options?.userOnly
    ? allEntries.filter((entry) => entry.role === "user")
    : allEntries;
  if (filtered.length === 0) {
    return { entries: [], clamped: false, hasEarlier: false, hasLater: false };
  }

  const clamped =
    (mode.kind === "from" && mode.from > totalTurns) ||
    (mode.kind === "around" && mode.around > totalTurns);

  let start = 0;
  let end = filtered.length;

  if (mode.kind === "tail" || clamped) {
    end = filtered.length;
    start = Math.max(0, end - mode.limit);
  } else if (mode.kind === "from") {
    const foundStart = filtered.findIndex((entry) => entry.ordinal >= mode.from);
    start = foundStart === -1 ? filtered.length : foundStart;
    const foundBefore =
      mode.before !== undefined
        ? filtered.findIndex((entry) => entry.ordinal >= (mode.before ?? Number.POSITIVE_INFINITY))
        : -1;
    const maxEnd = foundBefore === -1 ? filtered.length : foundBefore;
    end = Math.min(Math.max(start, maxEnd), start + mode.limit);
  } else if (mode.kind === "before") {
    const foundBefore = filtered.findIndex((entry) => entry.ordinal >= mode.before);
    end = foundBefore === -1 ? filtered.length : foundBefore;
    start = Math.max(0, end - mode.limit);
  } else {
    // mode.kind === "around"
    const firstAfter = filtered.findIndex((entry) => entry.ordinal > mode.around);
    const leCount = firstAfter === -1 ? filtered.length : firstAfter;
    const hasTarget = leCount > 0 && filtered[leCount - 1]?.ordinal === mode.around;
    const beforeAvail = hasTarget ? leCount - 1 : leCount;
    const afterAvail = filtered.length - leCount;
    const slots = hasTarget ? mode.limit - 1 : mode.limit;
    const wantBefore = Math.floor(slots / 2);
    const wantAfter = slots - wantBefore;
    let takeBefore = Math.min(beforeAvail, wantBefore);
    let takeAfter = Math.min(afterAvail, wantAfter);
    let leftover = slots - takeBefore - takeAfter;
    if (leftover > 0 && takeAfter < afterAvail) {
      const add = Math.min(leftover, afterAvail - takeAfter);
      takeAfter += add;
      leftover -= add;
    }
    if (leftover > 0 && takeBefore < beforeAvail) {
      takeBefore += Math.min(leftover, beforeAvail - takeBefore);
    }
    start = (hasTarget ? leCount - 1 : leCount) - takeBefore;
    end = leCount + takeAfter;
  }

  const hasEarlier = start > 0;
  const hasLater = end < filtered.length;
  return {
    entries: filtered.slice(start, end),
    clamped,
    hasEarlier,
    hasLater,
    ...(hasLater ? { firstLaterOrdinal: filtered[end]?.ordinal } : {}),
  };
}

export interface BudgetedEntry {
  ordinal: number;
  usedTokens: number;
  settled: boolean;
}

export function shrinkWindowToBudget<E extends BudgetedEntry>(input: {
  entries: readonly E[];
  mode: HistoryWindowMode;
  clamped: boolean;
  budgetTokens: number;
  windowHasEarlier: boolean;
  windowHasLater: boolean;
  windowFirstLaterOrdinal?: number;
}): {
  keptSettled: E[];
  keptLive: E[];
  hasEarlier: boolean;
  hasLater: boolean;
  firstLaterOrdinal?: number;
} {
  const { entries, mode, clamped, budgetTokens } = input;
  if (entries.length === 0) {
    return {
      keptSettled: [],
      keptLive: [],
      hasEarlier: input.windowHasEarlier,
      hasLater: input.windowHasLater,
      ...(input.windowFirstLaterOrdinal !== undefined
        ? { firstLaterOrdinal: input.windowFirstLaterOrdinal }
        : {}),
    };
  }

  let lo = 0;
  let hi = entries.length - 1;

  if (mode.kind === "from" && !clamped) {
    lo = 0;
    hi = 0;
    let used = entries[0]?.usedTokens ?? 0;
    for (let i = 1; i < entries.length; i += 1) {
      const cost = entries[i]?.usedTokens ?? 0;
      if (used + cost > budgetTokens) break;
      used += cost;
      hi = i;
    }
  } else if (mode.kind === "around" && !clamped) {
    let focusIdx = 0;
    for (let i = 1; i < entries.length; i += 1) {
      if (
        Math.abs((entries[i]?.ordinal ?? 0) - mode.around) <
        Math.abs((entries[focusIdx]?.ordinal ?? 0) - mode.around)
      ) {
        focusIdx = i;
      }
    }
    lo = focusIdx;
    hi = focusIdx;
    let used = entries[focusIdx]?.usedTokens ?? 0;
    let leftBlocked = false;
    let rightBlocked = false;
    while ((!leftBlocked && lo > 0) || (!rightBlocked && hi < entries.length - 1)) {
      const canLeft = !leftBlocked && lo > 0;
      const canRight = !rightBlocked && hi < entries.length - 1;
      const leftDist = canLeft
        ? Math.abs((entries[lo - 1]?.ordinal ?? 0) - mode.around)
        : Number.POSITIVE_INFINITY;
      const rightDist = canRight
        ? Math.abs((entries[hi + 1]?.ordinal ?? 0) - mode.around)
        : Number.POSITIVE_INFINITY;
      if (leftDist <= rightDist) {
        const cost = entries[lo - 1]?.usedTokens ?? 0;
        if (used + cost <= budgetTokens) {
          used += cost;
          lo -= 1;
        } else {
          leftBlocked = true;
        }
      } else {
        const cost = entries[hi + 1]?.usedTokens ?? 0;
        if (used + cost <= budgetTokens) {
          used += cost;
          hi += 1;
        } else {
          rightBlocked = true;
        }
      }
    }
  } else {
    // tail, before, or clamped: anchor at newest entry and drop oldest first.
    hi = entries.length - 1;
    lo = hi;
    let used = entries[hi]?.usedTokens ?? 0;
    for (let i = hi - 1; i >= 0; i -= 1) {
      const cost = entries[i]?.usedTokens ?? 0;
      if (used + cost > budgetTokens) break;
      used += cost;
      lo = i;
    }
  }

  const droppedEarlier = lo > 0;
  const droppedLater = hi < entries.length - 1;
  const kept = entries.slice(lo, hi + 1);
  const keptSettled = kept.filter((entry) => entry.settled);
  const keptLive = kept.filter((entry) => !entry.settled);
  const hasEarlier = input.windowHasEarlier || droppedEarlier;
  const hasLater = input.windowHasLater || droppedLater;
  const firstLaterOrdinal = droppedLater ? entries[hi + 1]?.ordinal : input.windowFirstLaterOrdinal;

  return {
    keptSettled,
    keptLive,
    hasEarlier,
    hasLater,
    ...(firstLaterOrdinal !== undefined ? { firstLaterOrdinal } : {}),
  };
}
