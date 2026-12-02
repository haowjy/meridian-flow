import { defineEventHandler } from "nitro/h3";
import { serveOutputAsset } from "../../../../../../lib/output-route.js";

export default defineEventHandler(serveOutputAsset);
