export default {
  accountId: "4bdf1bb654a55c93f7cb8453382030c7",
  worker: {
    name: "meridian-flow-backup-monitor",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-12-01",
    workersDev: true,
    previewUrls: false,
    observability: {
      enabled: true,
    },
    triggers: [
      { type: "scheduled", schedule: "*/5 * * * *" },
      // Weekly "watch the watcher" summary (Mondays 13:00 UTC).
      { type: "scheduled", schedule: "0 13 * * 1" },
    ],
    env: {
      BACKUPS_STAGING: {
        type: "r2",
        name: "meridian-flow-backups-staging",
      },
      // Uncomment once meridian-flow-backups-production exists (runbook step 2):
      // BACKUPS_PRODUCTION: {
      //   type: "r2",
      //   name: "meridian-flow-backups-production",
      // },
      EMAIL: {
        type: "send-email",
      },
      ALERT_FROM_EMAIL: {
        type: "text",
        value: "backup-monitor@meridian-flow.com",
      },
      // Comma-separated environments to monitor on the 5-minute cron ("staging", "production").
      // Keep an environment out until its Postgres instance has WALG_S3_PREFIX configured.
      ENABLED_ENVIRONMENTS: {
        type: "text",
        value: "staging",
      },
      ALERT_TO_EMAIL: {
        type: "secret",
      },
      MONITOR_TOKEN: {
        type: "secret",
      },
    },
  },
};
