import { defineEventHandler } from "nitro/h3";
import { getApp } from "../../../../../../lib/app.js";
import {
  readerCredential,
  readerItemKey,
  readerSnapshotId,
} from "../../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const credential = readerCredential(event);
  const { outputs } = await getApp();
  return outputs.publication.document(credential, readerItemKey(event), readerSnapshotId(event));
});
