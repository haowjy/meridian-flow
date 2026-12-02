import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  PLAY_SESSION_STATE_BYTES,
  type PlaySessionState,
  type PublicOutput,
  type WebGameManifest,
} from "@meridian/contracts/outputs";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createWebGameSession,
  fetchPublicItemByUrl,
  getPublicGameManifest,
  getPublicOutputItem,
  getWebGameSession,
  saveWebGameSession,
} from "@/client/api/public-outputs-api";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { ListLine } from "@/components/ui/list-row";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { PublicMarkdown } from "./PublicMarkdown";
import { SnapshotNavTree } from "./SnapshotNavTree";

export type GameSaveStatus = "idle" | "saving" | "saved" | "error";

type StoredWebGameSession = {
  sessionId: string;
  playerToken?: string;
  snapshotId: string;
};

function storageKey(slugOrToken: string): string {
  return `meridian:play:${slugOrToken}`;
}

function readStoredSession(slugOrToken: string): StoredWebGameSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(slugOrToken));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredWebGameSession>;
    if (typeof parsed.sessionId === "string" && typeof parsed.snapshotId === "string") {
      return {
        sessionId: parsed.sessionId,
        snapshotId: parsed.snapshotId,
        ...(typeof parsed.playerToken === "string" ? { playerToken: parsed.playerToken } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredSession(slugOrToken: string, session: StoredWebGameSession): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(slugOrToken), JSON.stringify(session));
  } catch {
    // Ignore storage errors.
  }
}

function resolveRelativePath(entryPath: string, refPath: string): string | null {
  if (/^(https?:|data:|blob:|#|mailto:)/i.test(refPath.trim())) return null;
  try {
    const base = new URL(`https://game.invalid/${entryPath.replace(/^\/+/, "")}`);
    const resolved = new URL(refPath.trim(), base);
    return resolved.pathname.replace(/^\/+/, "");
  } catch {
    return null;
  }
}

function escapeInlineScript(code: string): string {
  return code.replace(/<\/script>/gi, "<\\/script>");
}

function assembleGameHtml(
  manifest: WebGameManifest,
  codeContents: ReadonlyMap<string, string>,
): string {
  const entryFile = manifest.codeFiles.find((file) => file.itemKey === manifest.entryItemKey);
  if (!entryFile) return "";
  const entryHtml = codeContents.get(entryFile.path) ?? "";
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const assetsByPath = new Map(
    manifest.assets.map((asset) => [asset.path, `${origin}${asset.url}`]),
  );

  // Inline local <link rel="stylesheet" href="..."> referencing snapshot code files.
  let html = entryHtml.replace(
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi,
    (match, href: string) => {
      const target = resolveRelativePath(entryFile.path, href);
      const css = target ? codeContents.get(target) : undefined;
      return css !== undefined ? `<style>${css}</style>` : match;
    },
  );

  // Inline local <script src="..."></script> referencing snapshot code files.
  html = html.replace(
    /<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (match, src: string) => {
      const target = resolveRelativePath(entryFile.path, src);
      const js = target ? codeContents.get(target) : undefined;
      return js !== undefined ? `<script>${escapeInlineScript(js)}</script>` : match;
    },
  );

  // Rewrite relative asset src/href attributes to absolute public asset URLs.
  html = html.replace(/\b(src|href)=["']([^"']+)["']/gi, (match, attr: string, rawUrl: string) => {
    const target = resolveRelativePath(entryFile.path, rawUrl);
    const assetUrl = target ? assetsByPath.get(target) : undefined;
    return assetUrl ? `${attr}="${assetUrl}"` : match;
  });

  return html;
}

function isPlainRecord(value: unknown): value is PlaySessionState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function WebGamePlayer({
  slugOrToken,
  publicOutput,
  filesOpen,
  onFilesOpenChange,
  resetSignal,
  onSaveStatusChange,
}: {
  slugOrToken: string;
  publicOutput: PublicOutput;
  filesOpen: boolean;
  onFilesOpenChange: (open: boolean) => void;
  resetSignal: number;
  onSaveStatusChange: (status: GameSaveStatus) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [manifest, setManifest] = useState<WebGameManifest | null>(null);
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [iframeKey, setIframeKey] = useState(0);

  const [selectedDocKey, setSelectedDocKey] = useState<string | null>(null);
  const [docMarkdown, setDocMarkdown] = useState<string | null>(null);
  const [docTitle, setDocTitle] = useState<string | null>(null);

  const sessionRef = useRef<StoredWebGameSession | null>(null);

  const ensureSession = useCallback(
    async (snapshotId: string): Promise<StoredWebGameSession> => {
      const current = sessionRef.current ?? readStoredSession(slugOrToken);
      if (current && current.snapshotId === snapshotId) {
        sessionRef.current = current;
        return current;
      }
      const created = await createWebGameSession(slugOrToken);
      const fresh: StoredWebGameSession = {
        sessionId: created.session.id,
        snapshotId: created.session.snapshotId,
        ...(created.playerToken ? { playerToken: created.playerToken } : {}),
      };
      sessionRef.current = fresh;
      writeStoredSession(slugOrToken, fresh);
      return fresh;
    },
    [slugOrToken],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);

    void getPublicGameManifest(slugOrToken, { signal: controller.signal })
      .then(async (loadedManifest) => {
        setManifest(loadedManifest);
        const entries = await Promise.all(
          loadedManifest.codeFiles.map(async (file) => {
            const res = await fetchPublicItemByUrl(file.url, { signal: controller.signal });
            return [file.path, res.item.markdown] as const;
          }),
        );
        const codeMap = new Map(entries);
        setSrcDoc(assembleGameHtml(loadedManifest, codeMap));
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.warn("Failed to load web game", err);
        setError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [slugOrToken, reloadSeq]);

  // Handle "New game" trigger from top bar.
  useEffect(() => {
    if (resetSignal === 0 || !manifest) return;
    let cancelled = false;
    onSaveStatusChange("saving");
    void createWebGameSession(slugOrToken)
      .then((created) => {
        if (cancelled) return;
        const fresh: StoredWebGameSession = {
          sessionId: created.session.id,
          snapshotId: created.session.snapshotId,
          ...(created.playerToken ? { playerToken: created.playerToken } : {}),
        };
        sessionRef.current = fresh;
        writeStoredSession(slugOrToken, fresh);
        onSaveStatusChange("saved");
        setIframeKey((k) => k + 1);
      })
      .catch(() => {
        if (!cancelled) onSaveStatusChange("error");
      });
    return () => {
      cancelled = true;
    };
  }, [resetSignal, manifest, slugOrToken, onSaveStatusChange]);

  // Validated postMessage bridge between sandboxed iframe and host.
  useEffect(() => {
    if (!manifest) return;

    const handleMessage = (event: MessageEvent) => {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow || event.source !== targetWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      const type = data.type;
      const requestId = typeof data.requestId === "string" ? data.requestId : undefined;
      if (!requestId) return;

      const reply = (payload: Record<string, unknown>) => {
        iframeRef.current?.contentWindow?.postMessage(payload, "*");
      };

      if (type === "meridian:load") {
        void (async () => {
          try {
            const stored = readStoredSession(slugOrToken);
            if (stored && stored.snapshotId === manifest.snapshotId) {
              try {
                const loaded = await getWebGameSession(slugOrToken, stored.sessionId, {
                  playerToken: stored.playerToken,
                });
                if (loaded.snapshotId === manifest.snapshotId) {
                  sessionRef.current = stored;
                  reply({ type: "meridian:loaded", requestId, state: loaded.state });
                  return;
                }
              } catch {
                // Fall through to create a fresh session if stored session is missing or mismatched.
              }
            }
            const created = await createWebGameSession(slugOrToken);
            const fresh: StoredWebGameSession = {
              sessionId: created.session.id,
              snapshotId: created.session.snapshotId,
              ...(created.playerToken ? { playerToken: created.playerToken } : {}),
            };
            sessionRef.current = fresh;
            writeStoredSession(slugOrToken, fresh);
            reply({ type: "meridian:loaded", requestId, state: created.session.state });
          } catch {
            reply({ type: "meridian:loaded", requestId, state: {}, error: "load_failed" });
          }
        })();
        return;
      }

      if (type === "meridian:save") {
        const nextState = data.state;
        if (!isPlainRecord(nextState)) {
          reply({ type: "meridian:saved", requestId, ok: false });
          return;
        }
        const byteSize = new TextEncoder().encode(JSON.stringify(nextState)).byteLength;
        if (byteSize > PLAY_SESSION_STATE_BYTES) {
          onSaveStatusChange("error");
          reply({ type: "meridian:saved", requestId, ok: false });
          return;
        }
        onSaveStatusChange("saving");
        void (async () => {
          try {
            const session = await ensureSession(manifest.snapshotId);
            await saveWebGameSession(slugOrToken, session.sessionId, nextState, {
              playerToken: session.playerToken,
            });
            onSaveStatusChange("saved");
            reply({ type: "meridian:saved", requestId, ok: true });
          } catch {
            onSaveStatusChange("error");
            reply({ type: "meridian:saved", requestId, ok: false });
          }
        })();
        return;
      }

      if (type === "meridian:reset") {
        onSaveStatusChange("saving");
        void (async () => {
          try {
            const created = await createWebGameSession(slugOrToken);
            const fresh: StoredWebGameSession = {
              sessionId: created.session.id,
              snapshotId: created.session.snapshotId,
              ...(created.playerToken ? { playerToken: created.playerToken } : {}),
            };
            sessionRef.current = fresh;
            writeStoredSession(slugOrToken, fresh);
            onSaveStatusChange("saved");
            reply({ type: "meridian:reset", requestId, ok: true, state: created.session.state });
          } catch {
            onSaveStatusChange("error");
            reply({ type: "meridian:reset", requestId, ok: false });
          }
        })();
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [manifest, slugOrToken, ensureSession, onSaveStatusChange]);

  useEffect(() => {
    if (!selectedDocKey) {
      setDocMarkdown(null);
      setDocTitle(null);
      return;
    }
    const controller = new AbortController();
    void getPublicOutputItem(slugOrToken, selectedDocKey, {
      snapshotId: publicOutput.snapshot.id,
      signal: controller.signal,
    })
      .then((res) => {
        setDocTitle(res.item.title);
        setDocMarkdown(res.item.markdown);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setDocTitle(null);
          setDocMarkdown(null);
        }
      });
    return () => controller.abort();
  }, [slugOrToken, selectedDocKey, publicOutput.snapshot.id]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-background">
      {error ? (
        <div className="grid flex-1 place-items-center p-6">
          <InlineErrorRow
            message={t`Couldn't load game.`}
            onRetry={() => setReloadSeq((n) => n + 1)}
          />
        </div>
      ) : loading || srcDoc === null ? (
        <div className="grid flex-1 place-items-center p-6">
          <ListLine status>
            <Trans>Loading game…</Trans>
          </ListLine>
        </div>
      ) : (
        <iframe
          key={iframeKey}
          ref={iframeRef}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          title={publicOutput.output.title}
          srcDoc={srcDoc}
          className="h-full w-full border-0 bg-background"
        />
      )}

      <Sheet open={filesOpen} onOpenChange={onFilesOpenChange}>
        <SheetContent side="right" className="w-80 gap-0 bg-chrome p-0 sm:max-w-md">
          <SheetHeader className="border-b border-border-subtle px-4 py-3">
            <SheetTitle>
              <Trans>Files</Trans>
            </SheetTitle>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <SnapshotNavTree
              nodes={publicOutput.snapshot.navTree}
              selectedItemKey={selectedDocKey}
              onSelectDocument={setSelectedDocKey}
            />
            {docMarkdown !== null && selectedDocKey ? (
              <div className="border-t border-border-subtle bg-paper p-4">
                {docTitle ? (
                  <h3 className="mb-3 text-base font-semibold text-foreground">{docTitle}</h3>
                ) : null}
                <PublicMarkdown
                  markdown={docMarkdown}
                  slugOrToken={slugOrToken}
                  currentItemKey={selectedDocKey}
                  onNavigateItem={setSelectedDocKey}
                />
              </div>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
