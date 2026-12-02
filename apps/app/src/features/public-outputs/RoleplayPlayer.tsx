import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { PublicOutput } from "@meridian/contracts/outputs";
import { Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import {
  createRoleplaySession,
  getPublicOutputItem,
  getRoleplaySession,
  runRoleplayTurn,
} from "@/client/api/public-outputs-api";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { ListLine } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { PublicMarkdown } from "./PublicMarkdown";
import { SnapshotNavTree } from "./SnapshotNavTree";

type Turn = {
  role: "user" | "assistant";
  content: string;
};

type StoredRoleplaySession = {
  sessionId: string;
  snapshotId: string;
};

function storageKey(slugOrToken: string): string {
  return `meridian:roleplay:${slugOrToken}`;
}

function readStoredRoleplay(slugOrToken: string): StoredRoleplaySession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(slugOrToken));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRoleplaySession>;
    if (typeof parsed.sessionId === "string" && typeof parsed.snapshotId === "string") {
      return { sessionId: parsed.sessionId, snapshotId: parsed.snapshotId };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredRoleplay(slugOrToken: string, value: StoredRoleplaySession): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(slugOrToken), JSON.stringify(value));
  } catch {
    // Ignore storage errors.
  }
}

function extractTurns(state: Record<string, unknown>): Turn[] {
  if (!Array.isArray(state.turns)) return [];
  const turns: Turn[] = [];
  for (const item of state.turns) {
    if (
      item &&
      typeof item === "object" &&
      (item as { role?: unknown }).role !== undefined &&
      typeof (item as { content?: unknown }).content === "string"
    ) {
      const turnRole = (item as { role: unknown }).role;
      if (turnRole === "user" || turnRole === "assistant") {
        turns.push({ role: turnRole, content: (item as { content: string }).content });
      }
    }
  }
  return turns;
}

export function RoleplayPlayer({
  slugOrToken,
  publicOutput,
  isSignedIn,
  canonOpen,
  onCanonOpenChange,
  resetSignal,
}: {
  slugOrToken: string;
  publicOutput: PublicOutput;
  isSignedIn: boolean;
  canonOpen: boolean;
  onCanonOpenChange: (open: boolean) => void;
  resetSignal: number;
}) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loadingSession, setLoadingSession] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [selectedCanonKey, setSelectedCanonKey] = useState<string | null>(null);
  const [canonTitle, setCanonTitle] = useState<string | null>(null);
  const [canonMarkdown, setCanonMarkdown] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Auto-resume stored session when signed in and snapshot matches.
  useEffect(() => {
    if (!isSignedIn) return;
    const stored = readStoredRoleplay(slugOrToken);
    if (!stored || stored.snapshotId !== publicOutput.snapshot.id) return;
    const controller = new AbortController();
    setLoadingSession(true);
    void getRoleplaySession(slugOrToken, stored.sessionId, { signal: controller.signal })
      .then((session) => {
        if (session.snapshotId === publicOutput.snapshot.id) {
          setSessionId(session.id);
          setTurns(extractTurns(session.state));
        }
      })
      .catch(() => {
        // Ignore stale or inaccessible stored session; next turn creates a fresh one.
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingSession(false);
      });
    return () => controller.abort();
  }, [isSignedIn, slugOrToken, publicOutput.snapshot.id]);

  // Handle "New session" trigger from top bar.
  useEffect(() => {
    if (resetSignal === 0 || !isSignedIn) return;
    let cancelled = false;
    setErrorMessage(null);
    setOutOfCredits(false);
    setLastFailedMessage(null);
    void createRoleplaySession(slugOrToken)
      .then((created) => {
        if (cancelled) return;
        setSessionId(created.session.id);
        setTurns([]);
        writeStoredRoleplay(slugOrToken, {
          sessionId: created.session.id,
          snapshotId: created.session.snapshotId,
        });
      })
      .catch(() => {
        if (!cancelled) setErrorMessage(t`Couldn't start a new session.`);
      });
    return () => {
      cancelled = true;
    };
  }, [resetSignal, isSignedIn, slugOrToken]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns.length, sending]);

  useEffect(() => {
    if (!selectedCanonKey) {
      setCanonTitle(null);
      setCanonMarkdown(null);
      return;
    }
    const controller = new AbortController();
    void getPublicOutputItem(slugOrToken, selectedCanonKey, {
      snapshotId: publicOutput.snapshot.id,
      signal: controller.signal,
    })
      .then((res) => {
        setCanonTitle(res.item.title);
        setCanonMarkdown(res.item.markdown);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setCanonTitle(null);
          setCanonMarkdown(null);
        }
      });
    return () => controller.abort();
  }, [slugOrToken, selectedCanonKey, publicOutput.snapshot.id]);

  if (!isSignedIn) {
    const redirectPath =
      typeof window === "undefined" ? `/o/${slugOrToken}` : window.location.pathname;
    const loginHref = `/login?redirect=${encodeURIComponent(redirectPath)}`;
    return (
      <div className="grid flex-1 place-items-center bg-chrome p-6">
        <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border-subtle bg-paper p-6 text-center">
          <h1 className={role.pageHeading}>{publicOutput.output.title}</h1>
          {publicOutput.output.description ? (
            <p className="text-sm text-muted-foreground">{publicOutput.output.description}</p>
          ) : null}
          <div className="pt-2">
            <Button asChild className="w-full">
              <a href={loginHref}>
                <Trans>Sign in to play</Trans>
              </a>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const sendMessage = async (messageText: string) => {
    const trimmed = messageText.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setErrorMessage(null);
    setOutOfCredits(false);
    setLastFailedMessage(null);

    const optimisticTurns: Turn[] = [...turns, { role: "user", content: trimmed }];
    setTurns(optimisticTurns);
    setDraft("");

    try {
      let activeSessionId = sessionId;
      if (!activeSessionId) {
        const created = await createRoleplaySession(slugOrToken);
        activeSessionId = created.session.id;
        setSessionId(activeSessionId);
        writeStoredRoleplay(slugOrToken, {
          sessionId: created.session.id,
          snapshotId: created.session.snapshotId,
        });
      }
      const response = await runRoleplayTurn(slugOrToken, activeSessionId, { message: trimmed });
      setTurns((prev) => [...prev, ...response.turns.filter((turn) => turn.role === "assistant")]);
    } catch (error) {
      setTurns(turns);
      const status = httpErrorStatus(error);
      if (status === 402) {
        setOutOfCredits(true);
      } else {
        setLastFailedMessage(trimmed);
        setErrorMessage(t`Couldn't send turn.`);
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-paper">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
          {loadingSession ? (
            <ListLine status>
              <Trans>Loading session…</Trans>
            </ListLine>
          ) : turns.length === 0 ? (
            <div className="flex flex-col gap-2 py-8 text-center">
              <h2 className={role.sectionHeading}>{publicOutput.output.title}</h2>
              {publicOutput.output.description ? (
                <p className="mx-auto max-w-lg text-sm text-muted-foreground">
                  {publicOutput.output.description}
                </p>
              ) : null}
            </div>
          ) : (
            turns.map((turn, index) => (
              <div
                key={`${turn.role}-${index}`}
                className={
                  turn.role === "user"
                    ? "ml-auto max-w-[85%] rounded-2xl bg-ink-fill-strong px-4 py-2.5 text-sm text-foreground"
                    : "prose-tokens document-prose max-w-none text-foreground"
                }
              >
                {turn.role === "user" ? (
                  <p className="whitespace-pre-wrap">{turn.content}</p>
                ) : (
                  <PublicMarkdown
                    markdown={turn.content}
                    slugOrToken={slugOrToken}
                    currentItemKey=""
                    onNavigateItem={(key) => {
                      setSelectedCanonKey(key);
                      onCanonOpenChange(true);
                    }}
                  />
                )}
              </div>
            ))
          )}

          {sending ? (
            <ListLine status>
              <Trans>Thinking…</Trans>
            </ListLine>
          ) : null}

          {outOfCredits ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-tint px-4 py-3 text-sm text-warning-ink">
              <span>
                <Trans>Out of credits.</Trans>
              </span>
              <Button asChild size="xs" variant="outline">
                <a href="/billing">
                  <Trans>Billing</Trans>
                </a>
              </Button>
            </div>
          ) : null}

          {errorMessage ? (
            <InlineErrorRow
              message={errorMessage}
              onRetry={lastFailedMessage ? () => void sendMessage(lastFailedMessage) : undefined}
            />
          ) : null}

          <div ref={bottomRef} />
        </div>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void sendMessage(draft);
        }}
        className="shrink-0 border-t border-border-subtle bg-chrome px-4 py-3"
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <Textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void sendMessage(draft);
              }
            }}
            placeholder={t`Write your action…`}
            rows={2}
            maxLength={4000}
            className="min-h-11 flex-1 bg-paper"
          />
          <Button type="submit" size="sm" disabled={!draft.trim() || sending}>
            <Send className="size-3.5" aria-hidden />
            <Trans>Send</Trans>
          </Button>
        </div>
      </form>

      <Sheet open={canonOpen} onOpenChange={onCanonOpenChange}>
        <SheetContent side="right" className="w-80 gap-0 bg-chrome p-0 sm:max-w-md">
          <SheetHeader className="border-b border-border-subtle px-4 py-3">
            <SheetTitle>
              <Trans>Canon</Trans>
            </SheetTitle>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <SnapshotNavTree
              nodes={publicOutput.snapshot.navTree}
              selectedItemKey={selectedCanonKey}
              onSelectDocument={setSelectedCanonKey}
            />
            {canonMarkdown !== null && selectedCanonKey ? (
              <div className="border-t border-border-subtle bg-paper p-4">
                {canonTitle ? (
                  <h3 className="mb-3 text-base font-semibold text-foreground">{canonTitle}</h3>
                ) : null}
                <PublicMarkdown
                  markdown={canonMarkdown}
                  slugOrToken={slugOrToken}
                  currentItemKey={selectedCanonKey}
                  onNavigateItem={setSelectedCanonKey}
                />
              </div>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
