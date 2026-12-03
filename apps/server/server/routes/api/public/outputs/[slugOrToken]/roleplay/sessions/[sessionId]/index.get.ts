import { defineEventHandler } from "nitro/h3";
import { readPublicPlaySession } from "../../../../../../../../lib/output-route.js";

export default defineEventHandler((event) => readPublicPlaySession(event, "roleplay"));
