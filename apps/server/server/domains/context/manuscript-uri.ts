import { formatAddress } from "@meridian/contracts/address";

export const MANUSCRIPT_URI = formatAddress({
  mount: { kind: "space" },
  path: "manuscript/Chapter 1",
});
