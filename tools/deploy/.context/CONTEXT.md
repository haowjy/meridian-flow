# Deploy pipeline

- `.railway/railway.ts` is the typed, human-applied Railway project and service
  configuration. CI does not plan or apply infrastructure.
- `deploy.sh <staging|production> [sha]` owns Railway CLI operations: set the
  release SHA without deploying, upload the root context, and wait for each
  deployment's terminal result. The server deploy's pre-deploy release command
  performs backup then migrations before dependent services deploy.
- `smoke-check.ts` owns provider-agnostic runtime probes for server health and
  readiness, app routing/login, release identity, and websocket upgrade.
- Staging push runs reusable CI then deploys and records `staging/smoke` on the
  commit. Production is a manual promotion gated on that status and records
  `production/smoke` after its own runtime checks.

Missing configuration, command failures, failed deployments, and smoke
mismatches must always fail non-zero with actionable output. No stub or
success-shaped fallback is permitted.
