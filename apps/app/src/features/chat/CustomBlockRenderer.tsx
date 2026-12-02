import { Trans } from "@lingui/react/macro";
import type { Block } from "@meridian/contracts/protocol";
import type { DirectInvocationResult } from "@meridian/thread-client";
import { componentBlockContent } from "@meridian/thread-client";
import { COMPONENT_REGISTRY } from "./component-registry";

export type CustomBlockRendererProps = {
  block: Block;
  threadId: string;
  directResult?: DirectInvocationResult | null;
};

export function CustomBlockRenderer({ block, threadId, directResult }: CustomBlockRendererProps) {
  const content = componentBlockContent(block.content);
  const kind = content?.kind ?? null;
  const Component = kind ? COMPONENT_REGISTRY[kind] : undefined;
  if (!content || !Component) return <UnknownComponentFallback block={block} />;
  return (
    <Component content={content} invocationResult={directResult ?? null} threadId={threadId} />
  );
}

function UnknownComponentFallback({ block }: { block: Block }) {
  return (
    <div
      className="chat-card [--chat-card-radius:var(--radius-lg)] [--chat-card-border:var(--color-border-subtle)] bg-ink-fill text-xs text-muted-foreground"
      data-block-id={block.id}
      data-block-type={block.blockType}
      data-block-seq={block.sequence}
      role="note"
    >
      <Trans>Can't display this item</Trans>
    </div>
  );
}
