import { defineEventHandler } from "nitro/h3";
import { savePublicWebGame } from "../../../../../../lib/output-route.js";

export default defineEventHandler(savePublicWebGame);
