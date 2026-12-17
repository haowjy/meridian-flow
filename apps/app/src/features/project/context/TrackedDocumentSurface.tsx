import { Trans } from "@lingui/react/macro";
import { Suspense } from "react";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { SurfaceLoadFailure } from "@/components/app/LoadFailure";
import { retryableLazy, SurfaceErrorBoundary } from "@/components/app/SurfaceErrorBoundary";
import type { DefinitionTarget } from "@/features/agents/definition/definition-target";
import type { EditorViewProps } from "@/features/editor/EditorView";
import { MainSurface } from "@/features/editor/MainSurface";
import { loadMars } from "@/lib/mars-schema";

const editorViewLazy = retryableLazy(() =>
  import("@/features/editor/EditorView").then((m) => ({ default: m.EditorView })),
);
const definitionEditorViewLazy = retryableLazy(() => {
  void loadMars();
  return import("@/features/agents/definition/DefinitionDocumentHost").then((m) => ({
    default: m.DefinitionEditorView,
  }));
});
const LazyEditorView = editorViewLazy.Component;
const LazyDefinitionEditorView = definitionEditorViewLazy.Component;

export function TrackedDocumentSurface({
  projectId,
  definition,
  editorProps,
}: {
  projectId: string;
  definition: DefinitionTarget | null;
  editorProps: EditorViewProps;
}) {
  const joinedMain = Boolean(editorProps.inMain && editorProps.active);
  return (
    <SurfaceErrorBoundary
      onReset={() => {
        editorViewLazy.reset();
        definitionEditorViewLazy.reset();
      }}
      fallback={(retryChunk) => (
        <MainSurface joined={joinedMain} className="h-full">
          <SurfaceLoadFailure
            title={<Trans>Couldn’t open this document</Trans>}
            onRetry={retryChunk}
          />
        </MainSurface>
      )}
    >
      <Suspense fallback={<DelayedContentSkeleton className="absolute inset-0" />}>
        {definition ? (
          <LazyDefinitionEditorView
            key={editorProps.documentId}
            projectId={projectId}
            target={definition}
            editorProps={editorProps}
          />
        ) : (
          <LazyEditorView {...editorProps} />
        )}
      </Suspense>
    </SurfaceErrorBoundary>
  );
}
