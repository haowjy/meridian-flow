import { useEffect, useRef } from "react";

/** Brings the active tab into view in its own horizontally scrolling nav. */
export function useScrollActiveIntoView(active: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return ref;
}
