import { defineEventHandler } from "nitro/h3";
import { contextDocumentAddress } from "./_helpers.js";

export default defineEventHandler((event) => contextDocumentAddress(event));
