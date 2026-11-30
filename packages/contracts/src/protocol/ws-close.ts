export const WS_CLOSE = {
  AUTH_FAILED: { code: 4401, reason: "auth_failed" },
  AUTH_ERROR: { code: 1011, reason: "auth_error" },
  ACCOUNT_CHANGED: { code: 4409, reason: "account-changed" },
  SERVER_SHUTDOWN: { code: 1012, reason: "server-shutdown" },
} as const;
