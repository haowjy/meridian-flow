import { projectToolPolicy } from "@meridian/contracts/agents";
import type { PromptBake, Thread, Turn } from "@meridian/contracts/threads";
import {
  bakedToolSurface,
  continuesFromLine,
  type HandoffSeedRenderer,
} from "../../threads/index.js";

type DestinationBinding = Parameters<HandoffSeedRenderer["renderSeed"]>[0]["destinationBinding"];

type RenderedHandoffExchange = {
  cutoffOrdinal: number | null;
  totalTurns: number | null;
  compactionCount: number;
  firstIncludedOrdinal: number | null;
  body: string | null;
};

// Stub until Part B (`thread_history` projection) lands and plugs in
// `readConversationWindow` + `describeTurn`/`describeBlock` here.
async function renderLastExchange(_input: {
  owner: Thread;
  cutoffTurn: Turn;
  sourceRef: string;
  historyReadable: boolean;
}): Promise<RenderedHandoffExchange> {
  return {
    cutoffOrdinal: null,
    totalTurns: null,
    compactionCount: 0,
    firstIncludedOrdinal: null,
    body: null,
  };
}

function isHistoryReadable(
  destinationBinding: DestinationBinding,
  inheritedBake: PromptBake | null,
): boolean {
  if (inheritedBake !== null) {
    return Object.hasOwn(bakedToolSurface(inheritedBake).builtins, "thread_history");
  }
  return projectToolPolicy(destinationBinding.configuration, "primary").has("thread_history");
}

function escapeXmlAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

export function createHandoffSeedRenderer(): HandoffSeedRenderer {
  return {
    async renderSeed({ owner, cutoffTurn, destinationBinding, inheritedBake }) {
      const sourceRef = owner.ref ?? owner.id;
      const historyReadable = isHistoryReadable(destinationBinding, inheritedBake);
      const exchange = await renderLastExchange({
        owner,
        cutoffTurn,
        sourceRef,
        historyReadable,
      });

      const titleAttr = owner.title ? ` title="${escapeXmlAttr(owner.title)}"` : "";
      const compactionPart =
        exchange.compactionCount > 0
          ? `, ${exchange.compactionCount} ${exchange.compactionCount === 1 ? "compaction" : "compactions"}`
          : "";
      const headerLine =
        exchange.cutoffOrdinal !== null && exchange.totalTurns !== null
          ? `Handed off from ${sourceRef} at turn ${exchange.cutoffOrdinal} (${exchange.totalTurns} ${exchange.totalTurns === 1 ? "turn" : "turns"}${compactionPart}).`
          : `Handed off from ${sourceRef}.`;

      const sections: string[] = [headerLine];
      if (exchange.body) {
        sections.push(`Last exchange in ${sourceRef}:\n${exchange.body}`);
      }
      if (historyReadable) {
        const lines: string[] = [`To read more of ${sourceRef}:`];
        if (exchange.firstIncludedOrdinal === null) {
          lines.push(`- Recent turns: thread_history(${JSON.stringify({ ref: sourceRef })})`);
        } else if (exchange.firstIncludedOrdinal > 1) {
          lines.push(
            `- Earlier turns: thread_history(${JSON.stringify({ ref: sourceRef, before: exchange.firstIncludedOrdinal })})`,
          );
        }
        lines.push(
          `- Writer messages only: thread_history(${JSON.stringify({ ref: sourceRef, user_only: true })})`,
        );
        lines.push(`- Search: thread_history(${JSON.stringify({ ref: sourceRef, query: "..." })})`);
        lines.push('- Tool calls: add include: ["tools"] (expand a turn with expand: N or "N.K")');
        sections.push(lines.join("\n"));
      }

      const modelText = [
        `<prior-session-context source="${escapeXmlAttr(sourceRef)}"${titleAttr}>`,
        sections.join("\n\n"),
        "</prior-session-context>",
        continuesFromLine(sourceRef),
      ].join("\n");

      return { modelText };
    },
  };
}
