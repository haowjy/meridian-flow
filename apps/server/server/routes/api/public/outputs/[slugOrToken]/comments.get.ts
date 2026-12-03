import { defineEventHandler } from "nitro/h3";
import { readOutputComments } from "../../../../../lib/output-route.js";

export default defineEventHandler(readOutputComments);
