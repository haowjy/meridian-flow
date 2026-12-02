import { defineEventHandler } from "nitro/h3";
import { createPublicPlaySession } from "../../../../../../../lib/output-route.js";

export default defineEventHandler((event) => createPublicPlaySession(event, "roleplay"));
