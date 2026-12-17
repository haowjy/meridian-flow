import { click, measure, run, wait } from "../bench.mts";

await run("open-chapter", 1, ["inline"], (size) => ({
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
