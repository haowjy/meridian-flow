import { defineEventHandler } from "nitro/h3";
import { contextDocumentAddress } from "../[scheme]/_helpers.js";

export default defineEventHandler((event) => contextDocumentAddress(event, "uploads"));
