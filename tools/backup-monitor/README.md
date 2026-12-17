# Meridian Flow Backup Monitor Worker

Cloudflare Worker (`meridian-flow-backup-monitor`) that checks Postgres backup heartbeats in Cloudflare R2 every 5 minutes and emails on failure, staleness, or recovery through Email Routing's `send_email` binding.

One Worker monitors both `staging` and `production` (`BACKUPS_STAGING` and `BACKUPS_PRODUCTION` R2 bindings), controlled by `ENABLED_ENVIRONMENTS` in [`cloudflare.config.ts`](./cloudflare.config.ts). It also exposes a token-protected `POST /check` route (`Authorization: Bearer <MONITOR_TOKEN>`) for on-demand checks and alert testing; all other HTTP paths return `404`.

## Thresholds

| Job | R2 heartbeat key | Max age |
|---|---|---|
| `archive` | `heartbeats/archive.json` | 15 minutes |
| `backup` | `heartbeats/backup.json` | 26 hours |
| `drill` | `heartbeats/drill.json` | 7 days 6 hours |

Alert deduplication state is stored in the same R2 bucket at `monitor/state/<job>.json`. An email is sent when a job goes from ok to failing, once a day while it stays failing, and when it recovers. State is updated only after `EMAIL.send()` succeeds, so a transient email error retries on the next 5-minute tick. A check that throws (an R2 read fails, the email can't send) marks that cron run as failed in the Worker's logs.

## Weekly summary (watching the watcher)

A second cron (`0 13 * * 1`, Mondays at 13:00 UTC) emails a weekly summary listing each enabled environment and each job's last `ok` heartbeat time, noting if any job failed or recovered during the past 7 days. If `ENABLED_ENVIRONMENTS` is empty, it sends nothing. Once an environment is enabled, a missing Monday email means the Worker itself (or Email Routing) is broken—check the Worker's logs and triggers.

## Deploy

Install dependencies inside `tools/backup-monitor` once, then deploy with `cf`:

```bash
cd tools/backup-monitor
pnpm install
```

First deploy (sets `ALERT_TO_EMAIL` to a verified Cloudflare Email Routing destination address and `MONITOR_TOKEN` to a random bearer token; never commit either):

```bash
cat <<EOF > /tmp/backup-monitor-secrets.env
ALERT_TO_EMAIL=<verified-email>
MONITOR_TOKEN=$(openssl rand -hex 24)
EOF
cf deploy --no-provision --secrets-file /tmp/backup-monitor-secrets.env
rm -f /tmp/backup-monitor-secrets.env
```

Subsequent deploys (keeps existing secrets):

```bash
cf deploy --no-provision
```

To rotate a secret later:

```bash
cf workers secrets update ALERT_TO_EMAIL \
  --worker meridian-flow-backup-monitor --type secret_text --text "<verified-email>"
```

## Enabling an environment

Leave an environment out of `ENABLED_ENVIRONMENTS` until its Postgres machine has `WALG_S3_PREFIX` and R2 credentials configured and has run an initial `pg-backup`, `pg-archive-check`, and `pg-restore-drill` (otherwise missing heartbeats alert immediately).

1. **Staging:** set `ENABLED_ENVIRONMENTS.value = "staging"` in [`cloudflare.config.ts`](./cloudflare.config.ts) and run `cf deploy --no-provision`.
2. **Production:** once `meridian-flow-backups-production` exists, uncomment `BACKUPS_PRODUCTION` in [`cloudflare.config.ts`](./cloudflare.config.ts), set `ENABLED_ENVIRONMENTS.value = "staging,production"`, and run `cf deploy --no-provision`.

## Testing an alert and recovery

Write a failing heartbeat to the backups bucket (keep `backup` and `drill` fresh if you only want one alert):

```bash
NOW="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
cf r2 objects put heartbeats/archive.json --bucket-name meridian-flow-backups-staging \
  --content-type application/json \
  --body "{\"job\":\"archive\",\"environment\":\"staging\",\"status\":\"fail\",\"timestamp\":\"${NOW}\",\"detail\":\"manual alert test\"}"
```

Either wait up to 5 minutes for the cron (when the environment is enabled) or trigger a check immediately (works even while the environment is disabled on cron):

```bash
curl -fsS -X POST \
  -H "Authorization: Bearer <MONITOR_TOKEN>" \
  "https://meridian-flow-backup-monitor.meridian-flow.workers.dev/check?env=staging"
```

An alert email arrives with subject `[Meridian Flow] [staging] backup alert: archive failed`, and `monitor/state/archive.json` records `status: "failing"`.

Write an `ok` heartbeat and trigger again to verify recovery:

```bash
NOW="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
cf r2 objects put heartbeats/archive.json --bucket-name meridian-flow-backups-staging \
  --content-type application/json \
  --body "{\"job\":\"archive\",\"environment\":\"staging\",\"status\":\"ok\",\"timestamp\":\"${NOW}\",\"detail\":\"manual recovery test\"}"
```

A recovery email arrives with subject `[Meridian Flow] [staging] backup recovered: archive ok`.
