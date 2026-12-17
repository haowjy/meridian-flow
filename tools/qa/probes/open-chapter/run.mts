import { click, measure, run, wait } from "../bench.mts";

await run({ scenario: "open-chapter", version: 3, layouts: ["inline"], server: "dev" }, (size) => ({
  open: measure(
    "open",
    size,
    12,
    40,
    () => click("Long Chapter"),
    () => {
      click("Browse files");
      wait("!document.querySelector('.document-prose[contenteditable=true]')");
    },
  ),
}));
