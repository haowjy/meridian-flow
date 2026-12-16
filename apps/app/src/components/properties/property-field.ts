/** One look for every editable field in the form: tint on hover and focus, focus border, amber when invalid. */
export const PROPERTY_FIELD_CLASS =
  "focus-ring min-w-0 rounded-sm border border-transparent bg-transparent px-1.5 text-xs placeholder:text-muted-foreground transition-colors hover:bg-ink-fill focus:border-focus focus:bg-ink-fill disabled:cursor-default coarse:min-h-10 aria-invalid:border-warning-ink aria-invalid:focus:border-warning-ink aria-invalid:[--focus-ring-color:var(--color-warning-ink)]";

export const ADD_PROPERTY_CLASS =
  "focus-ring inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-10 max-md:px-2.5 coarse:min-h-10 coarse:px-2.5";
