import { defineEventHandler } from "nitro/h3";
import { RELEASE_ID } from "../lib/release.js";

export default defineEventHandler(() => {
  return { status: "ok", service: "api", release: RELEASE_ID };
});
