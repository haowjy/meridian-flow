import { defineEventHandler, setResponseStatus } from "nitro/h3";
import { postOutputComment } from "../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const result = await postOutputComment(event);
  setResponseStatus(event, 201);
  return result;
});
