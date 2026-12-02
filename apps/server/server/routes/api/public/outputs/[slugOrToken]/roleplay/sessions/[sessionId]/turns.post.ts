import { defineEventHandler } from "nitro/h3";
import { runPublicRoleplayTurn } from "../../../../../../../../lib/output-route.js";

export default defineEventHandler(runPublicRoleplayTurn);
