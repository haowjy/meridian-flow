(() => {
  const samples = [];
  const channel = new MessageChannel();
  const editor = () => document.querySelector(".document-prose[contenteditable=true]");
  const ready = (size) =>
    editor()?.querySelectorAll(":scope > p[data-block-id]").length === size &&
    editor().querySelector("p.meridian-review-draft")?.textContent.includes("west");
  let pending;
  channel.port1.onmessage = () => {
    performance.mark("bench:end");
    const marks = performance
      .getEntriesByType("mark")
      .filter((m) => m.name.startsWith("review:") && m.startTime >= pending.start);
    samples.push({
      ms: pending.ms,
      path: pending.open ? "open" : marks.map((m) => m.name.slice(7)).join("+"),
    });
    pending = null;
  };
  window.__flowBench = {
    samples,
    ready,
    arm(key, size) {
      if (pending) throw Error("Previous frame still pending");
      const open = key === "open";
      if (open && editor()) throw Error("Chapter still open");
      if (!open) {
        const p = editor().querySelector("p.meridian-review-draft");
        editor().focus();
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && !node.data.includes("burning")) node = walker.nextNode();
        if (!node) throw Error("Missing changed paragraph text");
        getSelection().collapse(node, node.data.indexOf("burning"));
      }
      performance.clearMarks();
      window.addEventListener(
        open ? "click" : "keydown",
        (event) => {
          if (!event.isTrusted || (!open && event.key !== key)) throw Error("Unexpected input");
          performance.mark("bench:start");
          pending = { start: event.timeStamp, open };
          const frame = () => {
            if (open && !ready(size)) return requestAnimationFrame(frame);
            pending.ms = Number((performance.now() - event.timeStamp).toFixed(2));
            channel.port2.postMessage(null);
          };
          requestAnimationFrame(frame);
        },
        { capture: true, once: true },
      );
    },
  };
})();
