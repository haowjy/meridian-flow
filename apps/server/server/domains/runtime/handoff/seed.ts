import { projectToolPolicy } from "@meridian/contracts/agents";
import type { TurnId } from "@meridian/contracts/runtime";
import type { PromptBake, Thread, Turn } from "@meridian/contracts/threads";
import type { TokenizerFamily } from "@meridian-flow/runtime/gateway";
import {
  bakedToolSurface,
  continuesFromLine,
  type HandoffSeedRenderer,
  type ThreadRepositories,
} from "../../threads/index.js";
import { renderPageTurn } from "../spawn/history-result.js";
import { readConversationExcerpt } from "../spawn/thread-history.js";
import type { ToolRegistry } from "../tools/types.js";

export interface HandoffSeedRendererDeps {
  repos: ThreadRepositories;
  registry: ToolRegistry;
  tokenizerFor: (modelId: string | undefined) => TokenizerFamily;
}

type DestinationBinding = Parameters<HandoffSeedRenderer["renderSeed"]>[0]["destinationBinding"];

type RenderedHandoffExchange = {
  cutoffOrdinal: number | null;
  totalTurns: number | null;
  compactionCount: number;
  firstIncludedOrdinal: number | null;
  body: string | null;
};

async function renderLastExchange(
  deps: HandoffSeedRendererDeps,
  input: {
    owner: Thread;
    cutoffTurn: Turn;
    destinationBinding: DestinationBinding;
    sourceRef: string;
    historyReadable: boolean;
  },
): Promise<RenderedHandoffExchange> {
  const excerpt = await readConversationExcerpt({
    repos: deps.repos,
    registry: deps.registry,
    thread: input.owner,
    cutoffTurnId: input.cutoffTurn.id as TurnId,
    limit: 2,
    pairAlternating: true,
    tokenizer: deps.tokenizerFor(input.destinationBinding.configuration.model),
  });

  if (excerpt.turns.length === 0) {
    return {
      cutoffOrdinal: null,
      totalTurns: excerpt.totalTurns,
      compactionCount: excerpt.compactionCount,
      firstIncludedOrdinal: null,
      body: null,
    };
  }

  const refForHints = input.historyReadable ? input.sourceRef : undefined;
  const body = excerpt.turns.map((turn) => renderPageTurn(turn, refForHints)).join("\n\n");

  const first = excerpt.turns[0];
  const last = excerpt.turns[excerpt.turns.length - 1];
  return {
    cutoffOrdinal: last.number ?? null,
    totalTurns: excerpt.totalTurns,
    compactionCount: excerpt.compactionCount,
    firstIncludedOrdinal: first.number ?? null,
    body,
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

export function createHandoffSeedRenderer(deps: HandoffSeedRendererDeps): HandoffSeedRenderer {
  return {
    async renderSeed({ owner, cutoffTurn, destinationBinding, inheritedBake }) {
      const sourceRef = owner.ref ?? owner.id;
      const historyReadable = isHistoryReadable(destinationBinding, inheritedBake);
      const exchange = await renderLastExchange(deps, {
        owner,
        cutoffTurn,
        destinationBinding,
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
      if (cutoffTurn.role === "user" && exchange.cutoffOrdinal !== null) {
        sections.push(
          `The final message at turn ${exchange.cutoffOrdinal} is an unanswered writer request — respond to it directly.`,
        );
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
