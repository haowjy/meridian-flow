import { click, measure, run, wait } from "../bench.mts";

await run({ scenario: "open-chapter", version: 1, layouts: ["inline"], server: "dev" }, (size) => ({
  open: measure(
    "open",
    size,
    2,
    () => click("Long Chapter"),
    () => {
      click("Browse files");
      wait("!document.querySelector('.document-prose[contenteditable=true]')");
    },
  ),
}));
