import { click, evaluate, measure, press, run, wait } from "../bench.mts";

await run(
  { scenario: "review-typing", version: 2, layouts: ["inline", "side"], server: "excluded" },
  (size, layout) => {
    click("Long Chapter");
    wait(`__flowBench.ready(${size})`);
    press("Escape");
    click("Swap with main");
    wait("!!document.querySelector('[aria-label=\"Show side by side\"]')");
    if (layout === "side") {
      evaluate("document.querySelector('[aria-label=\"Show side by side\"]').click()");
      wait("!!document.querySelector('p.meridian-review-ref')");
    }
    wait(
      "document.getAnimations().every(a => a.effect.getTiming().iterations === Infinity || a.playState !== 'running')",
    );
    return {
      letter: measure("x", size, 6, 60, () => press("x")),
      enter: measure(
        "Enter",
        size,
        6,
        60,
        () => press("Enter"),
        () => press("Backspace"),
      ),
    };
  },
);
