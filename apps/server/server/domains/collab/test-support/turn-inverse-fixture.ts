import { randomUUID } from "node:crypto";
import { grantInProject, testFileGrant } from "../../../test-support/file-grants.js";
import {
  ALPHA_ID,
  createHarness,
  type createTestDatabase,
  PROJECT_ID,
  schema,
  THREAD_ID,
  TURN_ID,
  USER_ID,
  WORK_DRAFT_ID,
  WORK_ID,
} from "./collab-postgres-harness.js";
export async function inverseFixture(db: ReturnType<typeof createTestDatabase>) {
  const harness = createHarness(db),
    view = harness.crossWorkProbeFixture(),
    responseId = randomUUID();
  await db.insert(schema.modelResponses).values({
    id: responseId as never,
    turnId: TURN_ID,
    sequence: 1,
    provider: "mock",
    model: "mock",
    requestMessageCount: 1,
    predictedCacheState: "cold",
    predictedCacheReason: "facts_unavailable",
  });
  await harness.seedWriterDocument("Alpha Beta.\n\nBlue.", responseId);
  const grant = grantInProject(testFileGrant({ kind: "live" }, ALPHA_ID), PROJECT_ID, USER_ID);
  grant.principal.agent = {
    projectId: PROJECT_ID,
    chain: [],
    draftOwner: {
      owner: { kind: "work", workId: WORK_ID },
      draftId: WORK_DRAFT_ID,
      handle: null,
    },
    writeMode: "direct",
  };
  const context = {
    threadId: THREAD_ID,
    turnId: TURN_ID,
    responseIdentity: { modelResponseId: responseId },
    grant,
  };
  const target = {
    projectId: PROJECT_ID as never,
    owner: { kind: "work", workId: WORK_ID } as const,
    documentId: ALPHA_ID,
  };
  return { harness, view, responseId, context, target };
}
