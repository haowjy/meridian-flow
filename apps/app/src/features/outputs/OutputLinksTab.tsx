import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OutputTargetSummary } from "@meridian/contracts/outputs";
import { Check, Copy, ExternalLink, KeyRound, Rss } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { publicOutputRssUrl } from "@/client/api/public-outputs-api";
import {
  useCreateOutputToken,
  useOutputTokens,
  useRevokeOutputToken,
} from "@/client/query/useOutputs";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ListSection } from "@/components/ui/list-section";
import { role } from "@/components/ui/roles";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClock } from "@/hooks/use-clock";
import { formatRelativeTime } from "@/lib/relative-time";
import { publicOutputAbsoluteUrl, supportsRss } from "./output-labels";

type ExpiryOption = "never" | "7d" | "30d";

function computeExpiryIso(option: ExpiryOption): string | null {
  if (option === "never") return null;
  const days = option === "7d" ? 7 : 30;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export function OutputLinksTab({
  projectId,
  output,
}: {
  projectId: string;
  output: OutputTargetSummary;
}) {
  const isTokenBased = output.access !== "public";
  const { tokens, isLoading, isError, refetch } = useOutputTokens(projectId, output.id, {
    enabled: isTokenBased,
  });
  const createToken = useCreateOutputToken(projectId, output.id);
  const revokeToken = useRevokeOutputToken(projectId, output.id);

  const [label, setLabel] = useState("");
  const labelId = useId();
  const emailId = useId();
  const [email, setEmail] = useState("");
  const [expiry, setExpiry] = useState<ExpiryOption>("never");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const now = useClock(30_000);

  useEffect(() => {
    setLabel("");
    setEmail("");
    setExpiry("never");
    setCreatedUrl(null);
    setCopiedKey(null);
  }, [output.id]);

  const copyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedKey(key);
        setTimeout(() => {
          setCopiedKey((current) => (current === key ? null : current));
        }, 2000);
      },
      (error) => {
        notifyFailure({
          key: `output-copy:${key}`,
          title: t`Couldn't copy`,
          detail: error,
        });
      },
    );
  };

  if (!isTokenBased) {
    const publicUrl = output.slug ? publicOutputAbsoluteUrl(output.kind, output.slug) : null;
    const rssPath =
      output.slug && supportsRss(output.kind) ? publicOutputRssUrl(output.slug) : null;
    const rssUrl =
      rssPath && typeof window !== "undefined" ? `${window.location.origin}${rssPath}` : rssPath;

    return (
      <div className="flex flex-col gap-5">
        <section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-background p-4">
          <h3 className={role.groupLabel}>
            <Trans>Public link</Trans>
          </h3>
          {publicUrl ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={publicUrl} className="min-w-0 flex-1 font-mono text-xs" />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => copyText("public", publicUrl)}
              >
                {copiedKey === "public" ? (
                  <>
                    <Check className="size-3.5" aria-hidden />
                    <Trans>Copied</Trans>
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" aria-hidden />
                    <Trans>Copy link</Trans>
                  </>
                )}
              </Button>
              <Button asChild size="sm" variant="quiet">
                <a href={publicUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="size-3.5" aria-hidden />
                  <Trans>Open</Trans>
                </a>
              </Button>
            </div>
          ) : (
            <ListLine>
              <Trans>Set a public address in Publish settings.</Trans>
            </ListLine>
          )}
        </section>

        {rssUrl ? (
          <section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-background p-4">
            <h3 className={role.groupLabel}>
              <Trans>RSS feed</Trans>
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={rssUrl} className="min-w-0 flex-1 font-mono text-xs" />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => copyText("rss", rssUrl)}
              >
                {copiedKey === "rss" ? (
                  <>
                    <Check className="size-3.5" aria-hidden />
                    <Trans>Copied</Trans>
                  </>
                ) : (
                  <>
                    <Rss className="size-3.5" aria-hidden />
                    <Trans>Copy RSS</Trans>
                  </>
                )}
              </Button>
            </div>
          </section>
        ) : null}
      </div>
    );
  }

  const handleCreateToken = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel) return;
    const tokenKind = output.access === "invite-only" ? "invite" : "unlisted";
    void createToken
      .mutateAsync({
        kind: tokenKind,
        label: trimmedLabel,
        email: output.access === "invite-only" && email.trim() ? email.trim() : null,
        expiresAt: computeExpiryIso(expiry),
      })
      .then(
        (result) => {
          setCreatedUrl(publicOutputAbsoluteUrl(output.kind, result.token));
          setLabel("");
          setEmail("");
          setCopiedKey(null);
        },
        (error) => {
          notifyFailure({
            key: `output-token-create:${output.id}`,
            title: t`Couldn't create link`,
            detail: error,
          });
        },
      );
  };

  const handleRevokeToken = (tokenId: string) => {
    void revokeToken.mutateAsync(tokenId).catch((error) => {
      notifyFailure({
        key: `output-token-revoke:${tokenId}`,
        title: t`Couldn't revoke`,
        detail: error,
      });
    });
  };

  const activeTokens = tokens.filter((token) => token.revokedAt === null);

  return (
    <div className="flex flex-col gap-5">
      <form
        onSubmit={handleCreateToken}
        className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-background p-4"
      >
        <h3 className={role.groupLabel}>
          <Trans>Create access link</Trans>
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={labelId} className={role.subgroupLabel}>
              <Trans>Label</Trans>
            </label>
            <Input
              id={labelId}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder={t`Beta group A`}
              maxLength={200}
              required
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className={role.subgroupLabel}>
              <Trans>Expires</Trans>
            </span>
            <Select value={expiry} onValueChange={(v) => setExpiry(v as ExpiryOption)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="never">
                  <Trans>Never</Trans>
                </SelectItem>
                <SelectItem value="7d">
                  <Trans>7 days</Trans>
                </SelectItem>
                <SelectItem value="30d">
                  <Trans>30 days</Trans>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {output.access === "invite-only" ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={emailId} className={role.subgroupLabel}>
              <Trans>Email</Trans>
            </label>
            <Input
              id={emailId}
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={t`Optional email`}
              maxLength={254}
            />
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={!label.trim() || createToken.isPending}>
            {createToken.isPending ? <Trans>Creating…</Trans> : <Trans>Create link</Trans>}
          </Button>
        </div>

        {createdUrl ? (
          <div className="flex flex-col gap-2 rounded-md border border-primary/30 bg-primary/8 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={createdUrl} className="min-w-0 flex-1 font-mono text-xs" />
              <Button type="button" size="sm" onClick={() => copyText("created-token", createdUrl)}>
                {copiedKey === "created-token" ? (
                  <>
                    <Check className="size-3.5" aria-hidden />
                    <Trans>Copied</Trans>
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" aria-hidden />
                    <Trans>Copy link</Trans>
                  </>
                )}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              <Trans>Copy this link now. It won't be shown again.</Trans>
            </p>
          </div>
        ) : null}
      </form>

      <ListSection label={t`Active links`} level={2}>
        {isError ? (
          <InlineErrorRow message={t`Couldn't load links.`} onRetry={() => void refetch()} />
        ) : isLoading ? (
          <ListLine status>
            <Trans>Loading links…</Trans>
          </ListLine>
        ) : activeTokens.length === 0 ? (
          <ListLine>
            <Trans>No active links yet.</Trans>
          </ListLine>
        ) : (
          <div className="flex flex-col gap-0.5">
            {activeTokens.map((token) => (
              <ListRow
                key={token.id}
                icon={KeyRound}
                title={token.label}
                detail={token.email ?? undefined}
                meta={
                  token.expiresAt ? (
                    <span suppressHydrationWarning>
                      {t`Expires ${formatRelativeTime(token.expiresAt, now)}`}
                    </span>
                  ) : undefined
                }
                revealActions={false}
                actions={
                  <Button
                    type="button"
                    size="xs"
                    variant="quiet"
                    disabled={revokeToken.isPending}
                    onClick={() => handleRevokeToken(token.id)}
                  >
                    <Trans>Revoke</Trans>
                  </Button>
                }
              />
            ))}
          </div>
        )}
      </ListSection>
    </div>
  );
}
