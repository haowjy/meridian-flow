import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Tailwind-merge needs every custom text/shadow/tracking token listed or cn() drops the size
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["prose", "tier-compact", "tier-quoted"],
      shadow: ["raise", "float", "modal"],
      tracking: ["caps"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
