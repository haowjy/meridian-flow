import type { KeyboardEvent } from "react";

export function tabListKeys<T extends string>(
  values: readonly T[],
  value: T | null,
  onChange: (value: T) => void,
) {
  const tabStop = value !== null && values.includes(value) ? value : values[0];
  return {
    tabIndex: (tab: T) => (tab === tabStop ? 0 : -1),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const focusedValue = (event.target as HTMLElement | null)?.getAttribute("data-tab-value");
      const at =
        value !== null
          ? values.indexOf(value)
          : focusedValue !== null && focusedValue !== undefined
            ? values.indexOf(focusedValue as T)
            : -1;
      const last = values.length - 1;
      const next =
        event.key === "ArrowRight"
          ? at >= last
            ? 0
            : at + 1
          : event.key === "ArrowLeft"
            ? at <= 0
              ? last
              : at - 1
            : event.key === "Home"
              ? 0
              : event.key === "End"
                ? last
                : null;
      const target = next === null ? undefined : values[next];
      if (target === undefined) return;
      event.preventDefault();
      onChange(target);
      event.currentTarget
        .querySelector<HTMLElement>(`[data-tab-value="${CSS.escape(target)}"]`)
        ?.focus();
    },
  };
}
