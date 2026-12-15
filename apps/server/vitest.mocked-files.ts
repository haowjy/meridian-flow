export { asVitestGlob } from "../../tools/ci/vitest-shared";

export const mockedServerTests = [
  "server/lib/auth.test.ts",
  "server/lib/model-tools/sandbox-bash.test.ts",
  "server/domains/billing/adapters/stripe/stripe-gateway.test.ts",
  "server/routes/api/threads/[threadId]/messages.post.test.ts",
];
