import { Trans } from "@lingui/react/macro";
import { apiImageProxyPath } from "@meridian/contracts/protocol";
import type { PresentationSourceRun } from "@meridian/markup";
import {
  type documentMarks,
  type documentNodes,
  type NestedNode,
  nestNodes,
  nestTree,
} from "@meridian/prosemirror-schema";
import type { Mark as PMMark, Node as PMNode } from "@tiptap/pm/model";
import {
  createElement,
  Fragment,
  memo,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

import {
  inlinePictureSource,
  RemoteImagePlaceholder,
  remotePictureSource,
  useRemoteImageLoaded,
} from "@/core/editor/images";
import { classifyInlineCodeTarget, classifyLinkTarget } from "@/core/editor/links";
import { DocumentCodeBlock } from "./DocumentCodeBlock";
import { nodeAtPath } from "./markdown-parse-session";
import {
  releaseStreamingMarkdown,
  requestStreamingMarkdown,
  type StreamingMarkdownSnapshot,
  settledMarkdownDocument,
  streamingMarkdownSnapshot,
  subscribeStreamingMarkdown,
} from "./markdown-stream-service";
import {
  boundedRanges,
  type MarkdownReferenceOccurrence,
  type MarkdownSkillOccurrence,
  referenceForRun,
  skillsForRuns,
} from "./reference-occurrences";
import { SkillToken } from "./SkillToken";
import { InlineCodeReference, TranscriptReference } from "./TranscriptReference";

type Presentation = {
  source: string;
  runs: ReadonlyMap<string, PresentationSourceRun[]>;
  references: readonly MarkdownReferenceOccurrence[];
  skills: readonly MarkdownSkillOccurrence[];
};
const runKey = (kind: string, path: readonly number[]) => `${kind}:${path.join("/")}`;

function renderLink(mark: PMMark, content: ReactNode): ReactNode {
  const target = classifyLinkTarget(String(mark.attrs.href));
  if (target?.kind === "external") {
    return (
      <a
        href={target.url}
        data-link-kind="external"
        title={mark.attrs.title ?? undefined}
        target="_blank"
        rel="noopener noreferrer"
      >
        {content}
      </a>
    );
  }
  if (target) {
    return <TranscriptReference data-target-href={mark.attrs.href}>{content}</TranscriptReference>;
  }
  return content;
}

type DocumentNodeName = keyof typeof documentNodes;
type DocumentMarkName = keyof typeof documentMarks;

const MARK_RENDERERS: Record<DocumentMarkName, (content: ReactNode) => ReactNode> = {
  strong: (content) => <strong>{content}</strong>,
  em: (content) => <em>{content}</em>,
  code: (content) => <code>{content}</code>,
  strike: (content) => <s>{content}</s>,
  link: (content) => content,
  comment: (content) => content,
  inline_comment: (content) => content,
};

function formatLiteralComment(text: string, syntax: unknown, block: boolean): string {
  const open = syntax === "obsidian" ? "%%" : "<!--";
  const close = syntax === "obsidian" ? "%%" : "-->";
  if (text.length === 0) return `${open} ${close}`;
  if (block && text.includes("\n")) return `${open}\n${text}\n${close}`;
  return `${open} ${text} ${close}`;
}

type NodeRenderContext = {
  node: PMNode;
  content: () => ReactNode;
  openCode: PMNode | null;
};

const NODE_RENDERERS: Record<
  Exclude<DocumentNodeName, "text">,
  (ctx: NodeRenderContext) => ReactNode
> = {
  doc: ({ content }) => content(),
  paragraph: ({ node, content }) =>
    createElement(
      node.attrs.level === null ? "p" : `h${node.attrs.level}`,
      { style: node.attrs.align ? { textAlign: node.attrs.align } : undefined },
      content(),
    ),
  hard_break: () => <br />,
  horizontal_rule: () => <hr />,
  frontmatter: ({ node }) => (
    <details>
      <summary className="cursor-pointer select-none text-sm text-muted-foreground">
        <Trans>Properties</Trans>
      </summary>
      <pre>{node.textContent}</pre>
    </details>
  ),
  code_block: ({ node, openCode }) => (
    <DocumentCodeBlock node={node} throttle={node === openCode} diagrams={node !== openCode} />
  ),
  image: ({ node }) => <MarkdownImage node={node} />,
  reference: ({ node }) => {
    const label = wrapInlineMarks(String(node.attrs.label ?? ""), node.marks);
    const target = classifyLinkTarget(String(node.attrs.href ?? ""));
    return target ? (
      <TranscriptReference data-target-href={node.attrs.href}>{label}</TranscriptReference>
    ) : (
      label
    );
  },
  table: ({ node, content }) => (
    <div className="tableWrapper">
      <table
        data-align={node.attrs.align ?? undefined}
        style={
          node.attrs.align
            ? { marginLeft: "auto", marginRight: node.attrs.align === "center" ? "auto" : 0 }
            : undefined
        }
      >
        <tbody>{content()}</tbody>
      </table>
    </div>
  ),
  table_row: ({ content }) => <tr>{content()}</tr>,
  table_header: ({ node, content }) => (
    <th
      colSpan={node.attrs.colspan}
      rowSpan={node.attrs.rowspan}
      style={node.attrs.alignment ? { textAlign: node.attrs.alignment } : undefined}
    >
      {content()}
    </th>
  ),
  table_cell: ({ node, content }) => (
    <td
      colSpan={node.attrs.colspan}
      rowSpan={node.attrs.rowspan}
      style={node.attrs.alignment ? { textAlign: node.attrs.alignment } : undefined}
    >
      {content()}
    </td>
  ),
  comment_block: ({ node }) => (
    <p className="text-muted-foreground whitespace-pre-wrap">
      {formatLiteralComment(node.textContent, node.attrs.syntax, true)}
    </p>
  ),
  jsx_container: ({ content }) => content(),
  jsx_leaf: ({ node }) => (
    <pre>
      <code>{node.textContent}</code>
    </pre>
  ),
  figure: ({ node }) => (
    <figure>
      <MarkdownImage node={node} />
      {node.attrs.caption ? (
        <figcaption className="text-sm text-muted-foreground">
          {String(node.attrs.caption)}
        </figcaption>
      ) : null}
    </figure>
  ),
};

function renderResolvedReference(
  reference: MarkdownReferenceOccurrence,
  content: ReactNode,
): ReactNode {
  return (
    <TranscriptReference
      data-document-id={reference.kind === "document" ? reference.documentId : undefined}
      data-folder-id={reference.kind === "folder" ? reference.folderId : undefined}
      data-uri={reference.uri}
      data-authored-label="true"
      data-unavailable={reference.kind === "document" && reference.unavailable ? "true" : undefined}
    >
      {content}
    </TranscriptReference>
  );
}

function wrapInlineMarks(content: ReactNode, marks: readonly PMMark[]): ReactNode {
  let wrapped = content;
  for (const mark of marks) {
    if (mark.type.name === "link") continue;
    const render = MARK_RENDERERS[mark.type.name as DocumentMarkName];
    if (render) wrapped = render(wrapped);
  }
  return wrapped;
}

function children(
  node: PMNode,
  breaks: boolean,
  presentation?: Presentation,
  path: number[] = [],
  openCode: PMNode | null = null,
): ReactNode[] {
  const result: ReactNode[] = [];
  for (let index = 0; index < node.childCount; index++) {
    const child = node.child(index);
    if (child.type.name === "reference") {
      const run = presentation?.runs.get(runKey("link", [...path, index]));
      const reference = presentation && referenceForRun(run?.[0], presentation.references);
      const label = wrapInlineMarks(String(child.attrs.label ?? ""), child.marks);
      const target = classifyLinkTarget(String(child.attrs.href ?? ""));
      result.push(
        <Fragment key={index}>
          {reference ? (
            renderResolvedReference(reference, label)
          ) : target ? (
            <TranscriptReference data-target-href={child.attrs.href}>{label}</TranscriptReference>
          ) : (
            label
          )}
        </Fragment>,
      );
      continue;
    }
    const link = child.marks.find((mark) => mark.type.name === "link");
    if (!link) {
      result.push(
        <Fragment key={index}>
          {renderDocumentNode(child, breaks, presentation, [...path, index], openCode)}
        </Fragment>,
      );
      continue;
    }
    const key = index;
    const run = presentation?.runs.get(runKey("link", [...path, key]));
    const reference = presentation && referenceForRun(run?.[0], presentation.references);
    const labelPresentation =
      reference && presentation ? { ...presentation, skills: [] } : presentation;
    const label: ReactNode[] = [];
    for (; index < node.childCount; index++) {
      const part = node.child(index);
      if (!part.marks.some((mark) => mark.eq(link))) break;
      label.push(
        <Fragment key={index}>
          {renderDocumentNode(part, breaks, labelPresentation, [...path, index], openCode)}
        </Fragment>,
      );
    }
    index--;
    const hasSkills =
      presentation &&
      Array.from(
        { length: index - key + 1 },
        (_, offset) =>
          skillsForRuns(
            presentation.runs.get(runKey("text", [...path, key + offset])),
            presentation.source,
            presentation.skills,
          ).length > 0,
      ).some(Boolean);
    result.push(
      <Fragment key={key}>
        {reference
          ? renderResolvedReference(reference, label)
          : hasSkills
            ? label
            : renderLink(link, label)}
      </Fragment>,
    );
  }
  return result;
}

function siblingsOf(node: PMNode): PMNode[] {
  const siblings: PMNode[] = [];
  node.forEach((child) => {
    siblings.push(child);
  });
  return siblings;
}

function renderBlocks(
  blocks: readonly PMNode[],
  breaks: boolean,
  presentation: Presentation | undefined,
  path: number[],
  openCode: PMNode | null,
  first = 0,
): ReactNode[] {
  const render = (nodes: readonly NestedNode[]): ReactNode[] =>
    nodes.map((node) => {
      if (node.type === "block") {
        const index = first + node.index;
        return (
          <Fragment key={index}>
            {renderDocumentNode(
              blocks[node.index],
              breaks,
              presentation,
              [...path, index],
              openCode,
            )}
          </Fragment>
        );
      }
      if (node.type === "quote")
        return <blockquote key={key(node)}>{render(node.children)}</blockquote>;
      const items = node.items.map((item, i) => (
        <li
          key={i}
          data-checked={
            item.marker === "todo" || item.marker === "done"
              ? String(item.marker === "done")
              : undefined
          }
        >
          {render(item.children)}
        </li>
      ));
      return node.list.kind === "ordered" ? (
        <ol key={key(node)} start={node.list.start}>
          {items}
        </ol>
      ) : (
        <ul key={key(node)}>{items}</ul>
      );
    });
  const key = (node: NestedNode): number => {
    if (node.type === "block") return first + node.index;
    const inner = node.type === "quote" ? node.children[0] : node.items[0]?.children[0];
    return inner ? key(inner) : first;
  };
  return render(nestTree(nestNodes(blocks)));
}

function renderDocumentNode(
  node: PMNode,
  breaks = false,
  presentation?: Presentation,
  path: number[] = [],
  openCode: PMNode | null = null,
): ReactNode {
  if (node.isText) {
    const isCode = node.marks.some((mark) => mark.type.name === "code");
    const isLinked = node.marks.some((mark) => mark.type.name === "link");
    const skills =
      presentation && !isCode
        ? skillsForRuns(
            presentation.runs.get(runKey("text", path)),
            presentation.source,
            presentation.skills,
          )
        : [];
    const text = (value: string): ReactNode =>
      breaks
        ? value.split(/\r?\n|\r/).map((line, index) => (
            <Fragment key={index}>
              {index > 0 && <br />}
              {line}
            </Fragment>
          ))
        : value;
    let cursor = 0;
    const parts: ReactNode[] = [];
    for (const { from, to, skill } of skills) {
      parts.push(
        <Fragment key={`text-${from}`}>{text((node.text ?? "").slice(cursor, from))}</Fragment>,
      );
      parts.push(<SkillToken key={`skill-${from}`} {...skill} />);
      cursor = to;
    }
    parts.push(<Fragment key="tail">{text((node.text ?? "").slice(cursor))}</Fragment>);
    let content: ReactNode = parts;
    const codeTarget =
      node.text && isCode && !isLinked ? classifyInlineCodeTarget(node.text) : null;
    for (const mark of node.marks) {
      if (mark.type.name === "link") continue;
      if (mark.type.name === "code" && codeTarget) {
        content = <InlineCodeReference target={codeTarget}>{content}</InlineCodeReference>;
        continue;
      }
      if (mark.type.name === "inline_comment") {
        content = (
          <span className="text-muted-foreground">
            {formatLiteralComment(node.text ?? "", mark.attrs.syntax, false)}
          </span>
        );
        continue;
      }
      const render = MARK_RENDERERS[mark.type.name as DocumentMarkName];
      if (render) content = render(content);
    }
    return content;
  }
  const content = () =>
    node.isTextblock
      ? children(node, breaks, presentation, path, openCode)
      : renderBlocks(siblingsOf(node), breaks, presentation, path, openCode);
  const render = NODE_RENDERERS[node.type.name as Exclude<DocumentNodeName, "text">];
  return render ? render({ node, content, openCode }) : content();
}

function MarkdownImage({ node }: { node: PMNode }) {
  const source = String(node.attrs.src);
  const remote = remotePictureSource(source);
  const loaded = useRemoteImageLoaded(remote);
  const src = inlinePictureSource(source) ?? (remote && loaded ? apiImageProxyPath(remote) : null);
  if (src) {
    return (
      <img
        src={src}
        alt={node.attrs.alt ?? ""}
        title={node.attrs.title ?? undefined}
        style={node.attrs.width ? { width: node.attrs.width } : undefined}
      />
    );
  }
  return remote ? (
    <RemoteImagePlaceholder address={remote} alt={node.attrs.alt ?? ""} />
  ) : (
    (node.attrs.alt ?? "")
  );
}

const MarkdownGroup = memo(
  function MarkdownGroup({
    blocks,
    first,
    breaks,
    openCode,
  }: {
    blocks: readonly PMNode[];
    first: number;
    breaks: boolean;
    openCode: PMNode | null;
  }) {
    return renderBlocks(blocks, breaks, undefined, [], openCode, first);
  },
  (before, after) =>
    before.first === after.first &&
    before.breaks === after.breaks &&
    before.openCode === after.openCode &&
    before.blocks.length === after.blocks.length &&
    before.blocks.every((block, index) => block === after.blocks[index]),
);

function coveredBy(node: NestedNode): [number, number] {
  if (node.type === "block") return [node.index, node.index + 1];
  const inner = node.type === "quote" ? node.children : node.items.flatMap((item) => item.children);
  const ranges = inner.map(coveredBy);
  return [ranges[0]?.[0] ?? 0, ranges.at(-1)?.[1] ?? 0];
}

const MarkdownBlocks = memo(function MarkdownBlocks({
  snapshot,
  breaks,
}: {
  snapshot: StreamingMarkdownSnapshot | null;
  breaks: boolean;
}) {
  if (!snapshot) return null;
  const openCode = snapshot.openCode ? nodeAtPath(snapshot.blocks, snapshot.openCode) : null;
  return nestTree(nestNodes(snapshot.blocks)).map((group) => {
    const [from, to] = coveredBy(group);
    const blocks = snapshot.blocks.slice(from, to);
    return (
      <MarkdownGroup
        key={from}
        blocks={blocks}
        first={from}
        breaks={breaks}
        openCode={openCode && blocks.includes(openCode) ? openCode : null}
      />
    );
  });
});

function StaticTranscript({
  source,
  breaks,
  references,
  skills,
  streamId,
}: {
  source: string;
  breaks: boolean;
  references: readonly MarkdownReferenceOccurrence[];
  skills: readonly MarkdownSkillOccurrence[];
  streamId?: string;
}) {
  const { snapshot: settled, sourceMap } = settledMarkdownDocument(source, streamId, true);
  const presentation = useMemo(() => {
    const runs = new Map<string, PresentationSourceRun[]>();
    for (const run of sourceMap) {
      const key = runKey(run.kind, [run.at.block, ...run.at.path]);
      runs.set(key, [...(runs.get(key) ?? []), run]);
    }
    return {
      source,
      runs,
      references: boundedRanges(references, source.length),
      skills: boundedRanges(skills, source.length),
    };
  }, [source, sourceMap, references, skills]);
  return renderBlocks(
    settled.blocks,
    breaks,
    presentation,
    [],
    settled.openCode ? nodeAtPath(settled.blocks, settled.openCode) : null,
  );
}

export const DocumentMarkdown = memo(function DocumentMarkdown({
  source,
  breaks = false,
  streaming = false,
  streamId,
  className,
  references = [],
  skills = [],
}: {
  source: string;
  breaks?: boolean;
  streaming?: boolean;
  streamId?: string;
  className?: string;
  references?: readonly MarkdownReferenceOccurrence[];
  skills?: readonly MarkdownSkillOccurrence[];
}) {
  const live = useStreamingMarkdown(streamId, source, streaming);
  const hasPresentation = !streaming && (references.length > 0 || skills.length > 0);
  const settled = useMemo(() => {
    if (streaming || hasPresentation) return null;
    return settledMarkdownDocument(source, streamId, false).snapshot;
  }, [hasPresentation, source, streamId, streaming]);
  const snapshot = streaming ? live : settled;
  return (
    <div className={className}>
      {hasPresentation ? (
        <StaticTranscript
          source={source}
          breaks={breaks}
          references={references}
          skills={skills}
          streamId={streamId}
        />
      ) : (
        <MarkdownBlocks snapshot={snapshot} breaks={breaks} />
      )}
    </div>
  );
});
DocumentMarkdown.displayName = "DocumentMarkdown";

function useStreamingMarkdown(
  streamId: string | undefined,
  source: string,
  active: boolean,
): StreamingMarkdownSnapshot | null {
  const [snapshot, setSnapshot] = useState<StreamingMarkdownSnapshot | null>(() =>
    streamId ? streamingMarkdownSnapshot(streamId) : null,
  );
  useLayoutEffect(() => {
    if (!active || !streamId) return;
    const update = () => setSnapshot(streamingMarkdownSnapshot(streamId));
    const unsubscribe = subscribeStreamingMarkdown(streamId, update);
    update();
    return () => {
      unsubscribe();
      releaseStreamingMarkdown(streamId);
    };
  }, [active, streamId]);
  useLayoutEffect(() => {
    if (active && streamId) requestStreamingMarkdown(streamId, source);
  }, [active, source, streamId]);
  return snapshot;
}
