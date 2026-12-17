import { click, measure, press, run, wait } from "../bench.mts";

await run("review-typing", 1, ["inline", "side"], (size, layout) => {
  click("Long Chapter");
  wait(`__flowBench.ready(${size})`);
  press("Escape");
  click("Swap with main");
  wait("!!document.querySelector('[aria-label=\"Show side by side\"]')");
  if (layout === "side") {
    click("Show side by side");
    wait("!!document.querySelector('p.meridian-review-ref')");
  }
  return {
    letter: measure("x", size, 4, () => press("x")),
    enter: measure(
      "Enter",
      size,
      4,
      () => press("Enter"),
      () => press("Backspace"),
    ),
  };
});
