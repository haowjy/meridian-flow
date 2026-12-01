import {
  createPublicDispatcher,
  type PublicFetchPolicy,
  publicFetch as runtimePublicFetch,
} from "@meridian-flow/runtime/web/public-fetch";
import { OUTBOUND_CONNECT_OPTIONS } from "./outbound-http1.js";

export {
  isPublicAddress,
  PrivateAddressError,
  type PublicFetchPolicy,
} from "@meridian-flow/runtime/web/public-fetch";

export const publicAddressDispatcher = createPublicDispatcher({
  connectOptions: OUTBOUND_CONNECT_OPTIONS,
});

export function publicFetch(
  url: URL,
  policy: PublicFetchPolicy,
  init?: Parameters<typeof runtimePublicFetch>[2],
): ReturnType<typeof runtimePublicFetch> {
  return runtimePublicFetch(url, policy, init, publicAddressDispatcher);
}
