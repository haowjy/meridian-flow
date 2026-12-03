import { defineEventHandler, getRequestURL, setHeader } from "nitro/h3";
import { getApp } from "../../../../../lib/app.js";
import { readerCredential } from "../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const credential = readerCredential(event);
  const { outputs } = await getApp();
  setHeader(event, "Content-Type", "application/rss+xml; charset=utf-8");
  return outputs.rss(credential, getRequestURL(event).origin);
});
